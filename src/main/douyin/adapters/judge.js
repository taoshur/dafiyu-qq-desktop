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
              '只输出 JSON：{"worth":boolean,"category":"好笑|实用|涨知识|共鸣|萌|不确定","confidence":0-1,"reason":"引用具体证据","shareText":"一句话分享，可空"}'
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
      shareText: String(parsed.shareText || '').slice(0, 300)
    };
  }
  return { judge };
}

module.exports = { createOpenAIJudge, stripJson };
