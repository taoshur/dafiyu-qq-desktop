'use strict';

function dayKey(value = new Date(), timeZone = undefined) {
  const date = value instanceof Date ? value : new Date(value);
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    } catch { /* fall through to local time */ }
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function minutesOf(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function parseQuietWindow(value) {
  const match = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const start = minutesOf(match[1]);
  const end = minutesOf(match[2]);
  if (start == null || end == null) return null;
  return { start, end };
}

function isQuietNow(date = new Date(), quietHours = []) {
  const minutes = date.getHours() * 60 + date.getMinutes();
  for (const raw of Array.isArray(quietHours) ? quietHours : []) {
    const window = parseQuietWindow(raw);
    if (!window) continue;
    if (window.start === window.end) return true;
    if (window.start < window.end) {
      if (minutes >= window.start && minutes < window.end) return true;
    } else if (minutes >= window.start || minutes < window.end) {
      return true;
    }
  }
  return false;
}

class DailyLimiter {
  constructor({ clock = () => Date.now(), timeZone = undefined } = {}) {
    this.clock = clock;
    this.timeZone = timeZone;
    this.counts = new Map();
  }

  key(kind, now = this.clock()) {
    return `${kind}:${dayKey(now, this.timeZone)}`;
  }

  count(kind, now = this.clock()) {
    return this.counts.get(this.key(kind, now)) || 0;
  }

  canTake(kind, limit, now = this.clock()) {
    if (limit <= 0) return false;
    return this.count(kind, now) < limit;
  }

  take(kind, limit, now = this.clock()) {
    if (!this.canTake(kind, limit, now)) return false;
    const key = this.key(kind, now);
    this.counts.set(key, (this.counts.get(key) || 0) + 1);
    return true;
  }

  snapshot() {
    return Object.fromEntries(this.counts);
  }
}

class Cooldown {
  constructor({ clock = () => Date.now() } = {}) {
    this.clock = clock;
    this.lastAt = new Map();
  }

  remainingMs(key, cooldownMs, now = this.clock()) {
    const last = this.lastAt.get(key) || 0;
    return Math.max(0, Number(cooldownMs) - (now - last));
  }

  canUse(key, cooldownMs, now = this.clock()) {
    return this.remainingMs(key, cooldownMs, now) === 0;
  }

  use(key, now = this.clock()) {
    this.lastAt.set(key, now);
  }
}

module.exports = { dayKey, parseQuietWindow, isQuietNow, DailyLimiter, Cooldown };
