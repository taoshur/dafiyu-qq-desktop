'use strict';

const { DatabaseSync } = require('node:sqlite');

/**
 * Write Douyin DM messages into qqbridge's Memory V4 message inbox.
 *
 * The bridge's existing extraction worker picks them up from `messages` and
 * turns them into facts/events. We use a `private:douyin:<sec_uid>` key so the
 * existing private-memory rules still apply, and map the owner to ownerQQ so
 * facts learned in Douyin are retrievable in the owner's other conversations.
 */
function createDouyinChatMemory({ dbFile, ownerQQ = '', ownerSecUid = '', log = () => {} } = {}) {
  function record({ friend, messages = [], includeSelf = true } = {}) {
    if (!dbFile || !friend?.sec_uid) return { inserted: 0 };
    const convKey = `private:douyin:${friend.sec_uid}`;
    const isOwnerChat = Boolean(
      (ownerSecUid && friend.sec_uid === ownerSecUid)
      || (ownerQQ && friend.uid && String(friend.uid) === String(ownerQQ))
    );
    let db;
    let inserted = 0;
    try {
      db = new DatabaseSync(dbFile);
      const insert = db.prepare(`INSERT OR IGNORE INTO messages
        (conv_key, seq, sender_qq, sender_name, text, sent_at, is_self, is_owner, extracted)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`);
      const now = Date.now();
      messages.forEach((message, index) => {
        const text = String(message.text || message.content || '').trim();
        if (!text) return;
        const self = message.from === 'me';
        if (self && !includeSelf) return;
        const senderQq = self ? '' : (isOwnerChat && ownerQQ ? String(ownerQQ) : String(friend.uid || friend.sec_uid));
        const senderName = self ? '大肥鱼' : String(friend.nick || message.sender || '好友');
        const at = Number(message.at) || Number(message.createdAt) || now;
        let hash = 2166136261;
        const stable = `${self ? 'me' : 'them'}:${index}:${text}`;
        for (let i = 0; i < stable.length; i += 1) hash = Math.imul(hash ^ stable.charCodeAt(i), 16777619);
        const seq = hash >>> 0;
        const result = insert.run(
          convKey,
          seq,
          senderQq,
          senderName,
          text.slice(0, 2000),
          at,
          self ? 1 : 0,
          !self && isOwnerChat ? 1 : 0
        );
        if (result.changes) inserted += 1;
      });
      return { inserted };
    } catch (error) {
      log('douyin', `chat memory write failed: ${error.message}`);
      return { inserted };
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }

  return { record };
}

module.exports = { createDouyinChatMemory };
