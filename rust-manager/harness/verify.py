"""End-to-end DSH fixture. Local synthetic model and MCP server only, Windows + psutil."""

import subprocess
import sys
import os
import time
import json
import threading
import queue
import re
import psutil
import tempfile
import urllib.request
from http.cookiejar import CookieJar
import urllib.error
import urllib.parse
from pathlib import Path

root = Path(__file__).resolve().parents[1]
cwd = root / "target"
node = root / "stage/resources/SnowLuma/node.exe"
folder = root / "stage/resources/harness"


def test(home):
    baseline = "--economy-baseline" in sys.argv
    unlock = "--economy-unlock" in sys.argv
    bootstrap = "--economy-bootstrap" in sys.argv
    final_send = bootstrap or "--economy-final" in sys.argv
    economy = final_send or baseline or unlock or "--economy" in sys.argv
    preview = "--preview" in sys.argv or "--trial" in sys.argv
    assert not (economy and preview)
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in {
            "SYSTEMROOT",
            "COMSPEC",
            "WINDIR",
            "SYSTEMDRIVE",
            "PATHEXT",
            "PROCESSOR_ARCHITECTURE",
            "NUMBER_OF_PROCESSORS",
        }
    }
    forms = [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TMP",
        "TEMP",
        "DSH_HOME",
    ]
    env.update({x: str(home / x) for x in forms})
    for x in forms:
        Path(env[x]).mkdir(exist_ok=True)
    h = Path(env["DSH_HOME"])
    env.update(
        PATH=str(node.parent) + ";" + str(Path(os.environ["SYSTEMROOT"]) / "System32"),
        NODE_USE_ENV_PROXY="1",
        HTTP_PROXY="http://127.0.0.1:1",
        HTTPS_PROXY="http://127.0.0.1:1",
        NO_PROXY="127.0.0.1,localhost",
        NODE_NO_WARNINGS="1",
    )
    import http.server

    calls = []

    class Fake(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(
                b'{"data":[{"id":"deepseek-flash","object":"model","owned_by":"deepseek"}]}'
            )

        def do_POST(self):
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            if economy and self.path.endswith("/files"):
                self.send_response(200)
                self.send_header("Content-Type","application/json")
                self.end_headers()
                self.wfile.write(json.dumps(dict(type="file",id="file_qa",filename="example.png",
                    size_bytes=len(raw),mime_type="image/png",created_at="2026-12-28T00:00:00Z")).encode())
                return
            j = json.loads(raw)
            print(
                "POST",
                self.path,
                j.get("model"),
                [t.get("name") for t in j.get("tools", [])][:20],
                flush=True,
            )
            calls.append(j)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()

            def event(t, **kw):
                self.wfile.write(
                    (
                        "event: "
                        + t
                        + "\ndata: "
                        + json.dumps(dict(type=t, **kw))
                        + "\n\n"
                    ).encode()
                )

            event(
                "message_start",
                message=dict(
                    id="msg_qa",
                    type="message",
                    role="assistant",
                    content=[],
                    model="deepseek-flash",
                    stop_reason=None,
                    stop_sequence=None,
                    usage=dict(input_tokens=4, output_tokens=0),
                ),
            )
            steps = ["qq_send_message","qq_wait_for_messages"] if economy else ["qq_draw" if preview else "qa_echo"]
            if unlock or bootstrap:
                steps.insert(0,"qq_get_prompt")
            tool = len(calls) <= len(steps)
            if tool:
                event(
                    "content_block_start",
                    index=0,
                    content_block=dict(
                        type="tool_use",
                        id="toolu_0"+str(len(calls)),
                        name="mcp__snowluma__"+steps[len(calls)-1],
                        input={},
                    ),
                )
                event(
                    "content_block_delta",
                    index=0,
                    delta=dict(type="input_json_delta", partial_json='{"finishReply":true}' if final_send and len(calls)==(2 if bootstrap else 1) else "{}"),
                )
            else:
                event(
                    "content_block_start",
                    index=0,
                    content_block=dict(type="text", text=""),
                )
                event(
                    "content_block_delta",
                    index=0,
                    delta=dict(type="text_delta", text="QA-OK"),
                )
            event("content_block_stop", index=0)
            event(
                "message_delta",
                delta=dict(
                    stop_reason="tool_use" if tool else "end_turn", stop_sequence=None
                ),
                usage=dict(input_tokens=4, output_tokens=3),
            )
            event("message_stop")

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    mock = "http://127.0.0.1:" + str(server.server_port)
    env.update(
        DEEPSEEK_API_KEY="sk-qa-not-real",
        DEEPSEEK_BASE_URL=mock,
        DSH_TELEMETRY_DISABLED="1",
    )
    if "--trial" in sys.argv:
        # Run the actual preview entry point. Override only the child model
        # endpoint in this test process. No test switch in the shipped runtime.
        try:
            subprocess.run([node, "--input-type=module", "-e", r"""
              import child from 'node:child_process';
              import {syncBuiltinESMExports} from 'node:module';
              import assert from 'node:assert/strict';
              import {writeFileSync,mkdirSync,readdirSync} from 'node:fs';
              import {join} from 'node:path';
              const repo=process.argv[1], mock=process.env.DEEPSEEK_BASE_URL;
              assert.match(mock,/^http:\/\/127\.0\.0\.1:\d+$/);
              const spawn=child.spawn;
              child.spawn=(cmd,args,options)=>{
                const env=options.env;
                assert.equal(env.DEEPSEEK_API_KEY,'sk-qa-not-real');
                for(const k of ['DEEPSEEK_BASE_URL','NODE_USE_ENV_PROXY','HTTP_PROXY','HTTPS_PROXY','NO_PROXY'])env[k]=process.env[k];
                writeFileSync(join(env.DSH_HOME,'cordis.patch.yml'),'\n- id: llm-deepseek\n  config:\n    baseURL: '+mock+'\n');
                return spawn(cmd,args,options);
              };
              syncBuiltinESMExports();
              const {preview}=await import('./preview.mjs');
              const fastPath={enabled:true,baseUrl:'https://api.deepseek.com',apiKey:'sk-qa-not-real'};
              writeFileSync(join(repo,'config.json'),JSON.stringify({role:{maxInjectChars:1000},socialV2:{fastPath,tools:{webSearch:false}}}));
              mkdirSync(join(repo,'state'));
              writeFileSync(join(repo,'state/current-role.json'),JSON.stringify({role:'Sample'}));
              mkdirSync(join(repo,'roles'));
              writeFileSync(join(repo,'roles/Sample.md'),'FixtureCard'+'x'.repeat(1000)+'BeyondRoleLimit');
              const result=await preview({repo,role:'Sample',note:'FixtureNote',messages:[{role:'user',text:'FixtureText'}]});
              assert.equal(result.text,'QA-OK');
              assert.deepEqual(result.tools,['qq_draw']);
              assert.equal(result.usage.requests,2);
              assert.equal(result.usage.tokens,14);
              assert.deepEqual(readdirSync(join(repo,'state')),['current-role.json']);
              assert.equal(readdirSync(process.env.TEMP).some(f=>f.startsWith('dafiyu-trial-')),false);
            """, home], cwd=folder, env=env, check=True, timeout=65)
            assert len(calls) == 2
            assert "BeyondRoleLimit" not in json.dumps(calls)
            for word in ["FixtureCard", "FixtureNote", "FixtureText"]:
                assert word in json.dumps(calls[0])
            print("Trial entry point, role, note, simulated tool, usage and cleanup OK")
        finally:
            server.shutdown()
            server.server_close()
        return
    with (h / "cordis.patch.yml").open("a", encoding="utf8") as f:
        f.write("\n- id: llm-deepseek\n  config:\n    baseURL: " + mock + "\n")
    stub = home / "src" / "mcp-snowluma-safe.js"
    stub.parent.mkdir()
    stub.write_text(
        """const rd=require('node:readline').createInterface({input:process.stdin});
rd.on('line',line=>{const {method,id,params}=JSON.parse(line);if(id===undefined)return;
const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:method==='tools/list'?{tools:[{name:'qa_echo',description:'Synthetic echo',inputSchema:{type:'object',properties:{}}}]}:method==='tools/call'?{content:[{type:'text',text:'ECHO-OK'}]}:{};
console.log(JSON.stringify({jsonrpc:'2.0',id,result}))})""",
        encoding="utf8",
    )
    if economy:
        stub.write_text(stub.read_text(encoding="utf8").replace(
            "[{name:'qa_echo',description:'Synthetic echo',inputSchema:{type:'object',properties:{}}}]",
            "['qq_wait_for_messages','qq_send_message','qq_get_prompt','qq_draw'].map(name=>({name,description:'Fixture',inputSchema:{type:'object',properties:{}}}))"
        ).replace("text:'ECHO-OK'", "text:JSON.stringify(params.name==='qq_wait_for_messages'?{ok:true,arrived:false,newMessages:[],unreadCount:0,localObservation:true}:{ok:true,sent:1})"),encoding="utf8")
    if final_send:
        stub.write_text(stub.read_text(encoding="utf8").replace("{ok:true,sent:1}",
            "{ok:true,sent:1,failed:0,localReady:!('finishReply' in params.arguments)}"),encoding="utf8")
    if baseline:
        stub.write_text(stub.read_text(encoding="utf8").replace("localObservation:true","timeout:true"),encoding="utf8")
    if preview:
        subprocess.run([node, "--input-type=module", "-e", """
          import {fixture} from './preview.mjs';
          fixture(process.argv[1],{socialV2:{tools:{webSearch:false}}});
        """, home], cwd=folder, env=env, check=True, timeout=10)
    w = h / "workspace"
    w.mkdir()
    # Use the same loader, tool whitelist, Node flags and host as the shipped adapter.
    options = json.loads(subprocess.check_output(
        [node, "--input-type=module", "-e", """
          import assert from 'node:assert/strict';
          import {readFileSync} from 'node:fs';
          import {createRequire} from 'node:module';
          import {resolve} from 'node:path';
          import {profile,reservePort,launchArgs} from './runtime.mjs';
          const root=createRequire(resolve('runtime.mjs'));
          const packages=JSON.parse(readFileSync('components.json','utf8'));
          const zod=root.resolve('zod');
          let consumers=0;
          for(const [name] of packages){
            if(!name.startsWith('@deepseek-ai/'))continue;
            const manifest=resolve('node_modules',name,'package.json');
            const pkg=JSON.parse(readFileSync(manifest,'utf8'));
            if(!pkg.dependencies?.zod)continue;
            assert.equal(createRequire(manifest).resolve('zod'),zod);
            consumers++;
          }
          assert(consumers>0);
          const patch=profile(process.argv[1],process.env.DSH_HOME,process.execPath);
          const rows=JSON.parse(readFileSync(patch,'utf8'));
          for(const id of ['otel','session-telemetry-otel','session-title-llm']){
            assert(rows.some(row=>row.id===id&&row.disabled===true));
          }
          const port=await reservePort();
          console.log(JSON.stringify({port,args:launchArgs(patch,port)}));
        """, home], env=env, cwd=folder, timeout=10,
    ))
    if baseline:
        i=options["args"].index("--import")
        assert options["args"][i+1].endswith("economy.mjs?install")
        del options["args"][i:i+2]
    selected = options["port"]
    assert 24000 <= selected < 49000
    start = time.perf_counter()
    p = subprocess.Popen(
        [node, *options["args"]],
        env=env,
        cwd=w,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    logs = queue.Queue()

    def listen():
        for line in p.stdout:
            logs.put(line.decode("utf8", "replace").strip())
        logs.put(False)

    threading.Thread(target=listen, daemon=True).start()
    buf = []
    try:
        while time.perf_counter() - start < 75:
            try:
                s = logs.get(timeout=1)
            except queue.Empty:
                continue
            if s is False:
                break
            match = re.search(r"dsh web: (http://127\.0\.0\.1:\d+/\?token=\S+)", s)
            if not match:
                if "token" not in s.lower() and "http" not in s.lower():
                    buf.append(s[:240])
                continue
            url = match.group(1)
            port = urllib.parse.urlsplit(url).port
            assert port == selected
            print("ready privateMiB", round(psutil.Process(p.pid).memory_info().private / 1048576, 1))
            print("started", round(time.perf_counter() - start, 2), "port", port)
            assert any(
                c.pid == p.pid
                and c.laddr.ip == "127.0.0.1"
                and c.laddr.port == port
                and c.status == "LISTEN"
                for c in psutil.net_connections(kind="tcp")
            )
            jar = CookieJar()
            client = urllib.request.build_opener(
                urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(jar)
            )
            try:
                client.open(url.split("?")[0], timeout=4)
            except urllib.error.HTTPError as e:
                assert e.code == 401
            else:
                raise AssertionError("DSH must require authentication")
            with client.open(url, timeout=5) as resp:
                assert resp.status == 200 and len(jar) > 0
            base = url.split("?")[0].rstrip("/")

            def rpc(endpoint, payload={}):
                args = (
                    {"request": payload}
                    if endpoint
                    in (
                        "workspace/create",
                        "session/create",
                        "session/prompt",
                        "session/page",
                    )
                    else payload
                )
                req = urllib.request.Request(
                    base + "/api/" + endpoint,
                    data=json.dumps(
                        {
                            "type": "client-request",
                            "rpcId": "dafiyu-qa-" + str(time.time_ns()),
                            "method": endpoint,
                            "payload": {"args": args},
                        }
                    ).encode(),
                    headers={"content-type": "application/json", "Origin": base},
                )
                try:
                    with client.open(req, timeout=10) as conn:
                        data = json.load(conn)
                except urllib.error.HTTPError as e:
                    raise AssertionError((endpoint, e.code)) from None
                ret = data.get("result", {})
                val = ret.get("value", {})
                assert ret.get("ok") is True, (
                    endpoint,
                    ret.get("error", {}).get("code"),
                )
                if endpoint == "agentPresets/list":
                    assert [x.get("id") for x in val.get("presets", [])] == [
                        "qq-chat-v2"
                    ]
                return val

            rpc("settings/describe")
            rpc("session/modelCatalog")
            rpc("agentPresets/list")
            if preview:
                token = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["token"][0]
                subprocess.run([node, "--input-type=module", "-e", """
                  import {turn,trialUsage} from './preview.mjs';
                  import {readFileSync} from 'node:fs';
                  const host=JSON.parse(readFileSync(0,'utf8'));
                  import {createTokenLedger} from '../qq-bridge/src/token-ledger.js';
                  import {join} from 'node:path';
                  // Model timestamps strictly ahead of the ledger clock.
                  const ledger=createTokenLedger({file:join(process.argv[1],'usage.jsonl'),now:()=>Date.now()-60000});
                  const text=await turn(host,process.argv[1],'preview-only',{model:'deepseek-flash',reasoningEffort:'high'},ledger);
                  const sample=trialUsage(ledger);
                  console.log('trial requests',sample.requests,'tokens',sample.tokens);
                  if(sample.tokens!==14||sample.requests!==2)throw Error('incomplete trial usage');
                  if(text!=='QA-OK')throw Error('missing answer');
                """, w], input=json.dumps(dict(origin=base,token=token)).encode(),
                    cwd=folder,env=env,check=True,timeout=25)
                assert len(calls)==2 and "模拟工具" in str(calls[1])
                assert (home / "src/used.log").read_text().strip()=="qq_draw"
                assert all(t["name"] in {"mcp__snowluma__qq_draw",
                    "mcp__snowluma__qq_qzone_reply","mcp__snowluma__qq_qzone_images","ask_user_question","todo_write"} for t in calls[0]["tools"])
                print("isolated preview, mock tool, disabled web search and reply OK")
                return
            ws = rpc("workspace/create", {"path": str(w)})
            assert "workspace" in ws
            if "workspace" in ws:
                session = rpc(
                    "session/create",
                    {
                        "workspaceId": ws["workspace"]["workspaceId"],
                        "agentPreset": "qq-chat-v2",
                    },
                )
                assert "sessionId" in session
                if "sessionId" in session:
                    sid = session["sessionId"]
                    token = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["token"][0]
                    subprocess.run(
                        [node, Path(__file__).with_name("follow.mjs")],
                        input=json.dumps(dict(base=base, token=token, sid=sid, economy=economy and not baseline, finalSend=final_send, bootstrap=bootstrap)).encode(),
                        cwd=w, env=env, timeout=22, check=True,
                    )
                    print("fixture received", len(calls))
                    page = rpc(
                        "session/page",
                        {
                            "address": {"kind": "session", "sessionId": sid},
                            "maxMessages": 15,
                        },
                    )
                    if economy:
                        if final_send:
                            assert len(calls)==(2 if bootstrap else 1) and "turn/end" in str(page) and "completed" in str(page)
                            assert "finishReply" in str(calls[-1]["tools"])
                            # Reading a live session page does not validate persisted tool lifecycles.
                            session_logs = list((h / "sessions").rglob(sid + "/session.v4.jsonl.zstd"))
                            assert len(session_logs) == 1
                            subprocess.run([node, "--input-type=module", "-e", r"""
                              import {readFileSync} from 'node:fs';
                              import {zstdDecompressSync} from 'node:zlib';
                              import {KNOWN_SESSION_EVENT_TYPES} from '@deepseek-ai/dsh-session';
                              import {restoreReleasedV4Artifact} from '@deepseek-ai/dsh-session-format-v3-to-v4';
                              import assert from 'node:assert/strict';
                              const raw=zstdDecompressSync(readFileSync(process.argv[1])).toString('utf8');
                              const [{type,...header},...events]=raw.trimEnd().split('\n').map(s=>JSON.parse(s));
                              assert.equal(type,'session');
                              restoreReleasedV4Artifact({header,events,inheritedEventCount:0},KNOWN_SESSION_EVENT_TYPES);
                              assert.equal(events.at(-1).type,'turn/end');
                              assert(events.some(e=>e.type==='tool/call' && e.data.name==='mcp__snowluma__qq_send_message'
                                && JSON.parse(e.data.arguments).finishReply===true));
                            """, session_logs[0]], cwd=folder, env=env, check=True, timeout=12)
                            if bootstrap:
                                assert "qq_get_prompt" in str(calls[-1]["messages"])
                                assert "mcp__snowluma__qq_draw" in str(calls[0]["tools"])
                                print("PASS bootstrap reads role then sends; requests",len(calls))
                                return
                            print("PASS final send requests 1 request JSON bytes",len(json.dumps(calls[0],ensure_ascii=False,separators=(",",":")).encode()))
                            return
                        assert len(calls)==(3 if baseline or unlock else 2)
                        assert "turn/end" in str(page) and "completed" in str(page)
                        tool_sets=[{item["name"] for item in call["tools"]} for call in calls]
                        assert ("mcp__snowluma__qq_draw" in tool_sets[0])==baseline
                        assert ("mcp__snowluma__qq_draw" in tool_sets[1])==(baseline or unlock)
                        assert "mcp__snowluma__qq_get_prompt" in tool_sets[0]
                        if not unlock:
                            assert tool_sets[0]==tool_sets[1]
                        print("PASS", "baseline" if baseline else "unlock" if unlock else "economy",
                              "requests",len(calls),"request JSON bytes",sum(len(json.dumps(x,ensure_ascii=False,separators=(",",":")).encode()) for x in calls))
                        return
                    assert (
                        len(calls) == 2
                        and "ECHO-OK" in str(calls[1])
                        and "QA-OK" in str(page)
                    )
                    assert "turn/end" in str(page) and "completed" in str(page)
                    tools = {item["name"] for item in calls[0]["tools"]}
                    assert "mcp__snowluma__qa_echo" in tools and tools <= {
                        "mcp__snowluma__qa_echo",
                        "ask_user_question",
                        "todo_write",
                    }, tools
                    print(
                        "session history, simulated tool round trip and tool scope OK"
                    )
            print("elapsed", round(time.perf_counter() - start, 2))
            group = [psutil.Process(p.pid)] + psutil.Process(p.pid).children(
                recursive=True
            )
            print(
                "privateMiB",
                [
                    (g.name(), round(g.memory_info().private / 1048576, 1))
                    for g in group
                ],
            )
            return
        print("failed", p.poll())
        raise RuntimeError("No web service ready")
    finally:
        server.shutdown()
        server.server_close()
        if p.poll() is None:
            children = psutil.Process(p.pid).children(recursive=True)
            p.terminate()
            p.wait(8)
            for child in children:
                if child.is_running():
                    child.terminate()


with tempfile.TemporaryDirectory(dir=cwd, prefix="launch-") as tmp:
    test(Path(tmp))
