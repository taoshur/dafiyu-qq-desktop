//! Private tutoring is local to a contiguous exchange, never a saved mode.
use super::*;
use regex::Regex;
use std::sync::LazyLock;

pub(crate) fn detail(t: &str) -> bool {
    has(
        t,
        &[
            "一次性说完",
            "一次说完",
            "一次性讲完",
            "一次讲完",
            "具体点",
            "具体一点",
            "详细点",
            "详细说",
            "详细讲",
            "详细解释",
            "说详细",
            "讲详细",
            "完整讲",
            "完整说",
            "分步讲",
            "展开讲",
            "讲清楚",
            "说清楚",
            "解题步骤",
        ],
    ) && !has(
        t,
        &[
            "不用",
            "不需要",
            "不要",
            "别讲",
            "别说",
            "不想听",
            "算了",
            "简单点",
            "简短点",
            "只要答案",
            "只给答案",
        ],
    )
}

pub(crate) fn question(t: &str) -> bool {
    static STUDY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"(这道?题|这个题|例题|习题|题目|这段代码|这个公式|这一步).{0,24}(怎么|为何|为什么|解|讲|思路|不会|不懂|看不明白)|",
        r"(怎么|怎样|如何|求|通过|解释|讲讲|为什么|推导).{0,42}(遍历|二叉树|递归|排序|算法|代码|函数|公式|电路|积分|求导|方程|证明|复杂度|矩阵|概率)|",
        r"(遍历|二叉树|递归|排序|算法|函数|公式|电路|积分|方程|复杂度|矩阵|概率).{0,32}(怎么|如何|为什么|求解|方法|原理|什么意思|不懂)|",
        r"(帮我|教我|给我)(解题|解一下|算一下|推导|讲一下这道)"
    )).unwrap()
    });
    STUDY.is_match(t)
}

fn follow(t: &str) -> bool {
    let t = t.trim_matches(|c: char| {
        c.is_whitespace() || "，,。？！?!~～…嘛吗啊呢呀吧啦🥹🥺😢😭🤔".contains(c)
    });
    matches!(
        t,
        "继续"
            | "继续说"
            | "继续讲"
            | "还有"
            | "然后"
            | "后面"
            | "接着"
            | "下一步"
            | "再讲一遍"
            | "举个例子"
            | "举例"
            | "没懂"
            | "看不懂"
            | "没看懂"
            | "听不懂"
            | "我没懂"
            | "还是不懂"
            | "为什么"
            | "不对"
            | "你算错了"
            | "简单点"
            | "只给答案"
            | "只要答案"
            | "答案"
            | "结果"
            | "换个说法"
            | "换种说法"
            | "怎么来的"
    ) || (t.chars().count() <= 24
        && (detail(t)
            || has(
                t,
                &[
                    "为什么是",
                    "为什么要这样",
                    "怎么分的",
                    "左子树",
                    "右子树",
                    "怎么算出来的",
                    "为什么选",
                    "下一步",
                    "这里怎么",
                    "这一步",
                    "只给提示",
                ],
            )))
}

fn confused(t: &str) -> bool {
    !t.is_empty() && t.chars().all(|c| "🥹🥺🤔😵😢😕😭😣😖😩❓".contains(c))
}

fn example(t: &str) -> bool {
    (t.contains("中序")
        && (t.contains("后序") || t.contains("先序") || t.contains("前序"))
        && t.contains(|c: char| c.is_ascii_alphanumeric()))
        || has(
            t,
            &[
                "以这个为例",
                "以此为例",
                "拿这个举例",
                "比如这道",
                "比如这个例子",
            ],
        )
}

pub(super) fn context(i: &Input<'_>, rows: &[V]) -> Option<(String, String)> {
    let t = i.text.trim();
    if i.me.is_empty()
        || !i.key.starts_with("private:")
        || t.starts_with('/')
        || has(
            t,
            &[
                "日记",
                "不讲了",
                "不用了",
                "不说了",
                "不用讲",
                "我会了",
                "换个话题",
                "算了",
            ],
        )
    {
        return None;
    }
    let new_question = question(t);
    let sample = example(t);
    let refers_back = has(
        t,
        &[
            "这道题",
            "这题",
            "这段代码",
            "这一步",
            "这个题",
            "这个公式",
            "上面这",
            "刚才的",
        ],
    );
    let mut active = new_question || (sample && t.contains("中序"));
    if !active && !sample && !follow(t) && !confused(t) {
        return None;
    }
    let mut history = Vec::new();
    let mut checked = traversal(t);
    let mut seq = i.seq;
    let mut left = 1100usize;
    let mut found_example = sample;
    let mut confirmed = false;
    let mut previous_reply = false;
    if !new_question || sample || refers_back {
        for m in rows
            .iter()
            .rev()
            .take(cap(&i.fast["historyCount"], 16).min(16))
        {
            let text = line(m).trim();
            let Some(at) = safe_integer(&m["time"]) else {
                break;
            };
            if !(0..=900_000).contains(&i.now.saturating_sub(at))
                || m["recalled"] == true
                || m["hasForward"] == true
                || m["hasMedia"] == true
                || m["media"].as_array().is_some_and(|a| !a.is_empty())
                || text.is_empty()
            {
                break;
            }
            let mine = m["isSelf"] == true;
            let mut stop = false;
            if !mine {
                if seq == 0 || sequence(&m["seq"]) != Some(seq - 1) || text.starts_with('/') {
                    break;
                }
                seq -= 1;
                if example(text) {
                    confirmed = true;
                    if found_example {
                        break;
                    }
                    found_example = true;
                    active |= text.contains("中序");
                    checked = traversal(text);
                } else if question(text) && !follow(text) {
                    confirmed = true;
                    active = true;
                    stop = true;
                } else if !follow(text) && !confused(text) {
                    break;
                }
            } else if previous_reply {
                continue;
            }
            let cost = text.encode_utf16().count() + 4;
            if cost > left {
                if mine {
                    continue;
                }
                if !sample {
                    return None;
                }
                break;
            }
            previous_reply |= mine;
            left -= cost;
            history.push(format!("{}：{text}", if mine { "我" } else { "对方" }));
            if stop {
                break;
            }
        }
    }
    // A deictic request may depend on code or a problem statement that
    // isn't a question itself. Keep the regular history in that case.
    if !active || (refers_back && !sample && !confirmed) {
        return None;
    }
    if sample && !confirmed {
        history.clear();
    }
    history.reverse();
    Some((history.join("\n"), checked.unwrap_or_default()))
}

// Accept only two labelled sequences of distinct ASCII letters. Check every
// subtree, not just membership of the two sets. Never guess missing nodes.
fn traversal(t: &str) -> Option<String> {
    if t.len() > 2048 || t.matches("中序").count() != 1 || t.matches("后序").count() != 1 {
        return None;
    }
    static SEQ: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(中序|后序|先序|前序)(?:遍历)?(?:序列)?[：:为是\s]*(?:[（(][左右根\s]+[）)])?[：:为是\s]*([A-Za-z](?:[ \t]*[A-Za-z]){1,25})[ \t]*(?:$|[\r\n，。；;]|[,]\s*[\p{Han}])"
    ).unwrap()
    });
    let mut parts = [None, None];
    for m in SEQ.captures_iter(t) {
        let index = match &m[1] {
            "中序" => 0,
            "后序" => 1,
            _ => return None,
        };
        let nodes: Vec<_> = m[2].chars().filter(char::is_ascii_alphabetic).collect();
        if nodes.iter().collect::<HashSet<_>>().len() != nodes.len()
            || parts[index].replace(nodes).is_some()
        {
            return None;
        }
    }
    let [Some(mid), Some(post)] = parts else {
        return None;
    };
    let mut pre = vec![];
    let mut splits = vec![];
    fn visit(
        mid: &[char],
        post: &[char],
        pre: &mut Vec<char>,
        splits: &mut Vec<String>,
    ) -> Option<()> {
        if mid.len() != post.len() {
            return None;
        }
        if mid.is_empty() {
            return Some(());
        }
        let (&root, rest) = post.split_last()?;
        let n = mid.iter().position(|c| *c == root)?;
        pre.push(root);
        if mid.len() > 1 {
            let label = |s: &[char]| {
                if s.is_empty() {
                    "空".to_owned()
                } else {
                    s.iter().collect()
                }
            };
            splits.push(format!(
                "{root}({},{})",
                label(&mid[..n]),
                label(&mid[n + 1..])
            ));
        }
        visit(&mid[..n], &rest[..n], pre, splits)?;
        visit(&mid[n + 1..], &rest[n..], pre, splits)
    }
    visit(&mid, &post, &mut pre, &mut splits)?;
    Some(format!(
        "先序 {}。根(左中序,右中序)：{}",
        pre.iter()
            .map(char::to_string)
            .collect::<Vec<_>>()
            .join(" "),
        splits.join(" ")
    ))
}
