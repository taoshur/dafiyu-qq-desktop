'use strict';

function stripJson(text) {
  const raw = String(text || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
}


function createLocalJudge({ minScore = 0.18 } = {}) {
  return {
    async judge(finding) {
      const score = Math.max(0, Number(finding.score) || 0);
      const worth = score >= minScore;
      const tags = Array.isArray(finding.tags) ? finding.tags.join(' ') : '';
      const category = /猫|狗|萌|宠/.test(tags + finding.title) ? '萌'
        : /笑|搞笑|沙雕/.test(tags + finding.title) ? '好笑'
          : /学|教程|知识|英语/.test(tags + finding.title) ? '涨知识'
            : '共鸣';
      return {
        worth,
        category,
        confidence: worth ? Math.min(0.9, 0.55 + score) : 0.2,
        reason: `本地规则：匹配度 ${score.toFixed(2)}，互动结构${worth ? '达标' : '不足'}`,
        shareText: '',
        comment: ''
      };
    },
    async reply() { return ''; }
  };
}

function createOpenAIJudge({ baseUrl = 'https://api.deepseek.com', apiKey = '', model = 'deepseek-chat', timeoutMs = 30000, log = () => {} } = {}) {
  async function judge(finding, evidence) {
    if (!apiKey) throw new Error('douyin judge apiKey 未配置');
    const endpoint = String(baseUrl).replace(/\/+$/, '') + (String(baseUrl).includes('/chat/completions') ? '' : '/chat/completions');
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 500,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: [
              '你是抖音内容筛选器。',
              '只根据给出的证据判断，不猜测视频画面，不编造评论。',
              '判断标准：转发/点赞高=想分享，收藏/点赞高=有实用价值，评论/点赞高=有讨论度。',
              '证据不足时必须 worth=false。',
              '如果值得，再写一句自然、简短、不暴露机器人口吻的中文评论，放在 comment 字段；不值得就留空。',
              '只输出 JSON：{"worth":boolean,"category":"好笑|实用|涨知识|共鸣|萌|不确定","confidence":0-1,"reason":"引用具体证据","shareText":"一句话分享，可空","comment":"一句评论，可空"}'
            ].join('\n')
          },
          {
            role: 'user',
            content: JSON.stringify({ finding, evidence })
          }
        ]
      }),
      signal: AbortSignal.timeout(Number(timeoutMs) || 30000)
    });
    if (!response.ok) throw new Error(`judge HTTP ${response.status}`);
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const parsed = stripJson(content);
    if (!parsed || typeof parsed.worth !== 'boolean') throw new Error('judge 返回不是合法 JSON');
    log('douyin', `judge worth=${parsed.worth} confidence=${parsed.confidence}`);
    return {
      worth: parsed.worth === true,
      category: String(parsed.category || '不确定').slice(0, 40),
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),
      reason: String(parsed.reason || '').slice(0, 500),
      shareText: String(parsed.shareText || '').slice(0, 300),
      comment: String(parsed.comment || '').slice(0, 220)
    };
  }
  async function reply({ friend = {}, messages = [], memory = null, latestText = '', previousReply = '' } = {}) {
    if (!apiKey) throw new Error('douyin judge apiKey 未配置');
    const recent = (Array.isArray(messages) ? messages : []).slice(-8).map((m) => ({
      from: m.from === 'me' ? '我' : '对方',
      text: String(m.text || m.content || '').slice(0, 300)
    }));
    const response = await fetch(String(baseUrl).replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        temperature: 0.45,
        max_tokens: 220,
        messages: [
          {
            role: 'system',
            content: [
              '你是大肥鱼，一个中文聊天搭子。',
              '根据对方最近的私信，写一条自然、简短、像真人的回复。',
              '不要暴露机器人身份，不要说教，不要连续追问，不要使用列表。',
              '如果给了你记得的主人信息，要自然认出来，不要说自己没记忆、不要重新自我介绍。',
              '只使用记忆里明确写出的事实。记忆里没有写的内容不要编造；不知道就说不记得，让对方提示。',
              previousReply ? `不要重复你上一句回复：${previousReply}` : '',
              '只回答 latestText 这一条；messages 只是上下文，不要复述旧回答，也不要把旧问题当成当前问题。',
              '只输出回复正文，不要加引号或解释。'
            ].join('\n')
          },
          { role: 'user', content: JSON.stringify({ friend: { nick: friend.nick || '' }, messages: recent, latestText: latestText || '', memory: memory?.text || '', previousReply: previousReply || '' }) }
        ]
      }),
      signal: AbortSignal.timeout(Number(timeoutMs) || 30000)
    });
    if (!response.ok) throw new Error(`reply HTTP ${response.status}`);
    const data = await response.json();
    return String(data?.choices?.[0]?.message?.content || '').trim().slice(0, 300);
  }

  return { judge, reply };
}

module.exports = { createOpenAIJudge, createLocalJudge, stripJson };
