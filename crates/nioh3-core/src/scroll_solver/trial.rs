//! Read-only previews. Every path is replayed from the selected scroll, never from
//! a client-supplied intermediate state.
use super::{
    format_candidate, format_slots, shift_protected_mask, slot_mask, FormattedCandidate,
    FormattedSlot,
};
use crate::lfmb::GameCatalog;
use crate::scroll_sim::{
    predict_round, step, step_with_prediction, CandidateEffect, ScrollAction, ScrollRules,
    ScrollSimState,
};
use serde::Serialize;

/// The baseline is calculated from the current branch, including any grade change.
fn keep_painting(
    rules: &ScrollRules,
    start: &ScrollSimState,
) -> Result<Option<CandidateEffect>, String> {
    let Some(round) = start.forecast(rules)?.painting_clears_needed else {
        return Ok(None);
    };
    let mut state = start.clone();
    for _ in 0..round {
        let out = step(rules, &state, ScrollAction::Keep)?;
        if out.painting_triggered {
            return Ok(out.painting_effect);
        }
        state = out.next_state;
    }
    Err("添画轮次与逐轮结果不一致，请重读存档".into())
}

#[derive(Debug, Serialize)]
pub struct TrialChoice {
    pub action: ScrollAction,
    pub replacement: Option<FormattedCandidate>,
    pub painting: Option<FormattedCandidate>,
}

#[derive(Debug, Serialize)]
pub struct TrialStep {
    pub choice: TrialChoice,
    pub grace: Option<FormattedCandidate>,
}

#[derive(Debug, Serialize)]
pub struct ScrollTrial {
    pub slots: Vec<FormattedSlot>,
    pub rarity: u8,
    pub protected_slots: Vec<usize>,
    pub history: Vec<TrialStep>,
    pub choices: Vec<TrialChoice>,
    pub finishing_in: Option<u16>,
    pub painting_in: Option<u16>,
    pub keep_painting: Option<FormattedCandidate>,
    pub painted: bool,
    pub remaining: u8,
    pub refills: usize,
}

pub fn preview_scroll_round(
    rules: &ScrollRules,
    raw: &ScrollSimState,
    actions: &[ScrollAction],
    protected_slots: &[usize],
    catalog: &GameCatalog,
) -> Result<ScrollTrial, String> {
    const LIMIT: usize = 25;
    if actions.len() > LIMIT {
        return Err("逐轮观星最多模拟 25 轮".into());
    }
    let mut state = raw.reroll_start(rules)?;
    let mut mask = slot_mask(protected_slots);
    let mut history = Vec::with_capacity(actions.len());
    let format = |c: &CandidateEffect| format_candidate(c, catalog);
    let choice = |action, out: &crate::scroll_sim::StepOutcome| TrialChoice {
        action,
        replacement: match action {
            ScrollAction::Keep => None,
            ScrollAction::Replace { slot } => {
                out.candidates.iter().find(|c| c.slot == slot).map(format)
            }
        },
        painting: out.painting_effect.as_ref().map(format),
    };
    for &action in actions {
        if let ScrollAction::Replace { slot } = action {
            if slot >= state.slots.len() || mask & (1 << slot) != 0 {
                return Err("无法替换该槽位，请检查槽位保护".into());
            }
        }
        let out = step(rules, &state, action)?;
        mask = shift_protected_mask(mask, out.finishing_moved_slot, out.painting_swapped_slots);
        history.push(TrialStep {
            choice: choice(action, &out),
            grace: out.finishing_grace.as_ref().map(format),
        });
        state = out.next_state;
    }
    let mut choices = Vec::new();
    if actions.len() < LIMIT && state.counter < u16::MAX {
        let pred = predict_round(rules, &state)?;
        let replace = pred
            .candidates
            .iter()
            .filter(|c| mask & (1 << c.slot) == 0)
            .map(|c| ScrollAction::Replace { slot: c.slot });
        for action in std::iter::once(ScrollAction::Keep).chain(replace) {
            let out = step_with_prediction(rules, &state, action, pred.clone())?;
            choices.push(choice(action, &out));
        }
    }
    let forecast = state.forecast(rules)?;
    Ok(ScrollTrial {
        slots: format_slots(&state, &[], catalog),
        rarity: state.rarity,
        protected_slots: (0..7).filter(|i| mask & (1 << i) != 0).collect(),
        history,
        choices,
        finishing_in: forecast.finishing_clears_needed,
        painting_in: forecast.painting_clears_needed,
        keep_painting: keep_painting(rules, &state)?.as_ref().map(format),
        painted: state.is_painted(),
        remaining: state.remaining_attempts,
        refills: (actions.len() + usize::from(!raw.unlocked))
            .saturating_sub(raw.remaining_attempts.into()),
    })
}
