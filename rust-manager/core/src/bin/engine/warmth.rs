//! The gateway owns the interactive idle window. Housekeeping never renews it.
use super::{Duration, Instant, V};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Policy {
    Eco,
    Balanced,
    Performance,
}
impl Policy {
    pub fn select(mode: &str, cfg: &V) -> Self {
        let fast = &cfg["socialV2"]["fastPath"];
        if fast["enabled"] == false || fast["apiKey"].as_str().is_none_or(|s| s.trim().is_empty()) {
            return Self::Eco;
        }
        match mode {
            "balanced" => Self::Balanced,
            "performance" => Self::Performance,
            _ => Self::Eco,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Eco => "eco",
            Self::Balanced => "balanced",
            Self::Performance => "performance",
        }
    }
}
pub struct Window {
    pub policy: Policy,
    pub idle: Duration,
    linger: Duration,
    touched: Option<Instant>,
}
impl Window {
    pub fn new(mode: &str, cfg: &V) -> Self {
        let setting = cfg["residentIdleSeconds"].as_u64();
        let seconds = |default| Duration::from_secs(setting.unwrap_or(default).clamp(3, 300));
        Self {
            policy: Policy::select(mode, cfg),
            idle: seconds(30),
            linger: seconds(120),
            touched: None,
        }
    }
    pub fn touch(&mut self, time: Instant) {
        self.touched = Some(time);
    }
    pub fn retain(&self, time: Instant, online: bool) -> bool {
        online
            && match self.policy {
                Policy::Eco => false,
                Policy::Balanced => self
                    .touched
                    .is_some_and(|t| time.saturating_duration_since(t) < self.linger),
                Policy::Performance => true,
            }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn preserve_economy_and_expire_only_after_last_chat() {
        let mut v = json!({"socialV2":{"fastPath":{"apiKey":"fixture"}}});
        let t = Instant::now();
        let at = |s| t + Duration::from_secs(s);
        let mut w = Window::new("balanced", &v);
        assert_eq!(w.idle, Duration::from_secs(30));
        assert!(!w.retain(t, true));
        w.touch(t);
        assert!(w.retain(at(119), true));
        assert!(!w.retain(at(120), true));
        w.touch(at(110));
        assert!(w.retain(at(120), true));
        assert!(!w.retain(at(120), false));
        assert!(!w.retain(at(230), true));
        let hot = Window::new("performance", &v);
        assert!(hot.retain(at(3600), true));
        assert!(!hot.retain(t, false));
        assert_eq!(Policy::select("invalid", &v), Policy::Eco);
        assert_eq!(Policy::select("balanced", &V::Null), Policy::Eco);
        v["socialV2"]["fastPath"]["enabled"] = json!(false);
        assert_eq!(Policy::select("performance", &v), Policy::Eco);
    }
}
