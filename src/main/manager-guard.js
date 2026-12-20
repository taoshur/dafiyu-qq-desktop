'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const TASK_NAME = 'DafiyuManagerGuard';
const HEARTBEAT_MS = 15000;
const STALE_MS = 45000;

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function vbsQuote(value) {
  return String(value || '').replace(/"/g, '""');
}

function guardScript(exePath, heartbeatFile, stoppedFile) {
  return `Option Explicit
Dim fso, shell, svc, procs, exe, heartbeat, stopped
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
exe = "${vbsQuote(exePath)}"
heartbeat = "${vbsQuote(heartbeatFile)}"
stopped = "${vbsQuote(stoppedFile)}"

If Not fso.FileExists(exe) Then WScript.Quit 0
If fso.FileExists(stopped) Then WScript.Quit 0

Set svc = GetObject("winmgmts:\\\\.\\root\\cimv2")
Set procs = svc.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='Dafiyu Control Center.exe'")
If procs.Count > 0 Then WScript.Quit 0

If fso.FileExists(heartbeat) Then
  If DateDiff("s", fso.GetFile(heartbeat).DateLastModified, Now) < 45 Then WScript.Quit 0
End If

shell.Run """" & exe & """", 0, False
`;
}

function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

function createManagerGuard({ exePath, stateDir, log = () => {} } = {}) {
  const heartbeatFile = path.join(stateDir, 'manager-heartbeat.txt');
  const stoppedFile = path.join(stateDir, 'manager-stopped.txt');
  const scriptFile = path.join(stateDir, 'manager-guard.vbs');
  let timer = null;
  let started = false;

  function heartbeat() {
    try { fs.writeFileSync(heartbeatFile, String(Date.now()), 'utf8'); } catch { /* ignore */ }
  }

  function clearIntentionalExit() {
    try { fs.rmSync(stoppedFile, { force: true }); } catch { /* ignore */ }
  }

  function markIntentionalExit() {
    try { writeFileAtomic(stoppedFile, JSON.stringify({ at: Date.now(), by: 'manager' }) + '\n'); } catch { /* ignore */ }
  }

  async function ensureTask() {
    try {
      writeFileAtomic(scriptFile, Buffer.from(`\uFEFF${guardScript(exePath, heartbeatFile, stoppedFile)}`, 'utf16le'));
    } catch (error) {
      log('guard', `script write failed: ${error.message}`);
      return { ok: false, reason: error.message };
    }
    const query = await run('schtasks', ['/Query', '/TN', TASK_NAME]);
    if (query.ok) return { ok: true, action: 'existing', taskName: TASK_NAME };
    const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
    const tr = `"${wscript}" "${scriptFile}"`;
    const created = await run('schtasks', [
      '/Create', '/TN', TASK_NAME, '/TR', tr, '/SC', 'MINUTE', '/MO', '1', '/RL', 'LIMITED', '/F'
    ]);
    if (!created.ok) {
      log('guard', `task create failed: ${(created.stderr || created.stdout || '').trim()}`);
      return { ok: false, reason: (created.stderr || created.stdout || '').trim() };
    }
    log('guard', `task registered: ${TASK_NAME}`);
    return { ok: true, action: 'created', taskName: TASK_NAME };
  }

  async function start() {
    if (started) return;
    started = true;
    clearIntentionalExit();
    heartbeat();
    timer = setInterval(heartbeat, HEARTBEAT_MS);
    if (timer.unref) timer.unref();
    const result = await ensureTask();
    if (!result.ok) log('guard', `watchdog unavailable: ${result.reason || 'unknown'}`);
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    started = false;
  }

  return { start, stop, heartbeat, markIntentionalExit, clearIntentionalExit, heartbeatFile, stoppedFile, scriptFile, taskName: TASK_NAME, staleMs: STALE_MS };
}

module.exports = { createManagerGuard, TASK_NAME };
