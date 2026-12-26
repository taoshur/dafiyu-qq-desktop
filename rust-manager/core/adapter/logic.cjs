// Keep the original JS paths for older native modules and compatibility tests.
module.exports=({change,desktop})=>{
 change('bridge.js',[
  ['function extractMediaFromSegments(segments) {', "function extractMediaFromSegments(segments) {\n  if(core?.segmentMedia && Array.isArray(segments))return core.segmentMedia(segments);"],
  ['function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf) {',[
   'function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf) {',
   '    if(core?.wakeReason){',
   '      const triggers=st.wakeConfig?.triggers??{};',
   '      const mentioned=!!quoteTargetIsSelf || (Array.isArray(event?.message)&&event.message.some(p=>p?.type==="at"&&String(p.data?.qq)===String(event?.self_id??"")));',
   '      const id=String(event?.user_id??event?.sender?.user_id??"");',
   '      return core.wakeReason({triggers,private:kind==="private",mentioned,text:String(plainContent??""),name:String(selfNickname||""),id,label:String(event?.sender?.card||event?.sender?.nickname||id),question:!!triggers.question&&isDirectedAtAi(plainContent),chance:Number(triggers.probability)>0&&Math.random()<Number(triggers.probability)})??null;',
   '    }'].join('\n')],
  ['const reachable = (seq) => seen.has(seq)', 'if(core?.readCursor) return core.readCursor(lastUnread,through,lowestBuffered,[...seen].filter(Number.isSafeInteger));\n    const reachable = (seq) => seen.has(seq)']
 ]);
 change('memory/quality.js',[
  [/^/,"import {core as policyCore} from '../native.js';\n"],
  ["  // Sensitive content", [
    '  if (policyCore?.candidateQuality) return policyCore.candidateQuality({text, now, kind:String(item.kind||""), category:String(item.category||"preference"),',
    '    certainty:String(item.certainty||""), evidence:Number(item.evidence_count??item.evidenceCount)||0, selfStated:item.selfStated===true||item.self_stated===true,',
    '    subject:Boolean(item.subjectQq||item.subjectName), happened:Number(item.happenedAt)||0, expires:Number(item.expiresAt)||0,ttl:Number(item.ttlDays??item.ttl_days)||0});',
    '  // Sensitive content'].join('\n')]
 ]);
 change(desktop+'control.js',[
 ["p.exe && p.exe.toLowerCase() === record.exe?.toLowerCase()",[
 "p.exe && (p.exe.toLowerCase() === record.exe?.toLowerCase() ||",
 "       (['dafiyu-host.exe','dafiyu-chat.exe'].some(name=>record.exe?.toLowerCase()===path.resolve(__dirname,'../../../'+name).toLowerCase()) &&",
 "        p.exe.toLowerCase() === path.resolve(__dirname,'../../../SnowLuma/node.exe').toLowerCase()))"].join('\n')]
 ]);

 const include=["'use strict';","'use strict';\nconst policy=require('../../../../qq-bridge/src/dafiyu-core.node');"];
 change(desktop+'douyin/mention-reply.js',[include,
   [/function commentId\(value\)[\s\S]+?\nfunction mentionText/,[
   'function mentionReplyTarget(item){',
   ' return policy.mentionTarget(String(item.aweme_id??""),String(item.comment_id??""),String(item.root_comment_id??""),Number(item.comment_level)||0,String(item.work_url||item.video_url||""))??null;',
   '}','function mentionText'].join('\n')]
 ]);
 change(desktop+'douyin/dedupe.js',[include,
   [/function findingKey\(finding = \{\}\) \{[\s\S]+?\n\}/,'function findingKey(finding={}){return policy.findingId(String(finding.awemeId||""),String(finding.url||""));}']
 ]);
 change(desktop+'douyin/write-guard.js',[include,
   [/    const rule = ACTIONS\[action\];[\s\S]+?    return \{ ok: true \};/,[
   '    const rule = Object.hasOwn(ACTIONS,action)?ACTIONS[action]:null;',
   '    if(!rule)return {ok:false,reason:"unknown-action"};',
   '    const limit = Number(rule.limit(config))||0;',
   '    return policy.writePermission(action,!!rule.enabled(config),!!config.writes.requireConfirm,confirm===true,limiter.canTake(action,limit),!!(cooldownMs>0&&key&&!cooldown.canUse(action+":"+key,cooldownMs)));'
   ].join('\n')]
 ]);
 change(desktop+'douyin/rate-limit.js',[
 ['this.counts = new Map();','this.counts = new native.RateBook();'],
 [/if \(!this.canTake\(kind, limit, now\)\) return false;[\s\S]+?return true;/,'return this.counts.take(this.key(kind,now),Number(limit));'],
 ['return Object.fromEntries(this.counts);','return this.counts.snapshot();'],
 ['this.lastAt = new Map();','this.lastAt = new native.RateBook();'],
 [/const last = this.lastAt.get\(key\)[\s\S]+?now - last\)\);/,'return this.lastAt.remaining(String(key),Number(cooldownMs),Number(now));'],
 ['this.lastAt.set(key, now);','this.lastAt.mark(String(key),Number(now));']
 ]);
};
