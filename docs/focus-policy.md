# CortexOps Focus Policy

This document defines the user-controlled attention layer for CortexOps.

`source-policy.md` defines what is valuable.
`ingestion-normalization.md` defines how raw inputs become signal objects.
`focus-policy.md` defines what the user wants CortexOps to emphasize next.

Every automation prompt should treat this file as an optional but important
policy layer. When focus rules are active, automations should use them to adjust
selection, prioritization, candidate pool routing, and follow-up actions.

## 1. Purpose

Focus rules let the user manually adjust CortexOps before the next automation
run.

Use focus rules when the user wants to:

- pay more attention to a source type, such as GitHub repositories
- track a topic for a limited period
- bias outputs toward product, engineering, or paper work
- prefer signals that can be tried, replicated, or turned into an artifact
- bias outputs toward job-search readiness and interview proof
- reduce attention on noisy topics
- make weekly or monthly recommendations reflect current personal goals

Focus rules should guide prioritization. They should not override source
quality, confidence, or basic relevance checks.

## 2. Operating Principles

1. Focus rules modify attention; they do not guarantee inclusion.
2. High-quality primary sources still outrank low-quality sources.
3. A focus rule can upgrade a borderline signal from P2 to P1, or from P1 to P0
   when the signal is also timely, actionable, and well-supported.
4. Low-confidence signals should still require manual review before entering
   product, engineering, or paper pools.
5. Expired focus rules should not affect new automation runs.
6. Every active focus rule should be visible, editable, pausable, and removable.

## 3. Focus Rule Schema

Use this schema for each focus rule:

```text
focus_id
name
description
status
priority_boost
source_types
content_tags
candidate_pool_boost
applies_to
start_date
end_date
review_cadence
created_at
updated_at
notes
```

Allowed `status` values:

```text
active
paused
expired
archived
```

Allowed `priority_boost` values:

```text
low
medium
high
```

Suggested `applies_to` values:

```text
daily_radar
weekly_execution_review
paper_radar
monthly_review
```

Suggested `candidate_pool_boost` values:

```text
product
paper
engineering
```

## 4. Active Focus Rules

> Note on `end_date`: `null` marks an evergreen long-term rule that remains active until explicitly paused or archived. Dated rules auto-expire after `end_date` and stop affecting runs automatically.

### Commercialization & GTM Teardown

```yaml
focus_id: focus-commercialization-gtm-teardown
name: Commercialization & GTM Teardown
description: Continuously capture AI startup pricing strategies (seat, usage,
  hybrid, outcome-based), vertical GTM teardowns, 2B ROI proof, retention,
  churn diagnostics, and unit economics cases across daily, weekly, and
  monthly radar runs.
status: active
priority_boost: high
source_types:
  - official_blog
  - product_launch
  - newsletter
  - podcast
  - personal_blog
  - x_post
  - industry_report
  - media_article
  - community_discussion
content_tags:
  - business model
  - GTM
  - pricing
  - retention
  - unit economics
  - 2B
  - B2B
  - enterprise AI
  - ROI
  - vertical AI
  - AI PM
candidate_pool_boost:
  - product
applies_to:
  - daily_radar
  - weekly_execution_review
  - monthly_review
start_date: 2026-12-18
end_date: null
review_cadence: weekly
created_at: 2026-12-18
updated_at: 2026-12-18
notes: Long-term core rule. Ensure daily and weekly radars go beyond models,
  papers, and open-source launches to surface concrete commercialization
  mechanics, pricing experiments, distribution moats, enterprise adoption
  friction, and unit-economics teardowns.
```

### Job Interview Proof

```yaml
focus_id: focus-job-interview-proof
name: Job Interview Proof
description: Time-boxed sprint rule through pre-Spring Festival (2027-02-05).
  Boost signals that cleanly translate into 2B AI PM judgment, Eval case
  studies, or 1-3 day Vibe Coding prototypes, with a single lightweight
  interview-angle hint rather than heavy multi-field homework.
status: active
priority_boost: high
source_types:
  - official_blog
  - product_launch
  - github_repo
  - github_release
  - newsletter
  - podcast
  - personal_blog
  - x_post
  - industry_report
  - media_article
  - community_discussion
content_tags:
  - 2B
  - B2B
  - enterprise AI
  - AI PM
  - Vibe Coding
  - AI coding
  - workflow automation
  - agent workflow
  - eval
  - MVP
  - prototype
  - GTM
  - ROI
  - portfolio
  - interview story
candidate_pool_boost:
  - product
  - engineering
applies_to:
  - daily_radar
  - weekly_execution_review
  - monthly_review
start_date: 2026-12-18
end_date: 2027-02-05
review_cadence: weekly
created_at: 2026-07-02
updated_at: 2026-12-18
notes: Slimmed sprint rule. Do NOT downgrade unrelated commercialization or
  cross-disciplinary signals; only boost matching signals and add one short
  hint ("面试切入点") on the card. Auto-expires after 2027-02-05 for seamless
  return to long-term mode.
```

### GitHub Practice Fit

```yaml
focus_id: focus-github-practice-fit
name: GitHub Practice Fit
description: Long-term GitHub noise filter. Block recurring high-star
  incumbents and heavy infrastructure repos; pass through at most 1-2 fresh
  projects per daily run that can be tried in 1-3 hours and converted into a
  portfolio demo or product insight.
status: active
priority_boost: medium
source_types:
  - github_repo
  - github_release
  - github_issue
  - github_pull_request
content_tags:
  - agent
  - AI coding
  - eval
  - memory
  - workflow
  - developer tool
  - demo
  - MVP
  - portfolio
candidate_pool_boost:
  - product
  - engineering
applies_to:
  - daily_radar
  - weekly_execution_review
  - monthly_review
start_date: 2026-07-01
end_date: null
review_cadence: weekly
created_at: 2026-07-01
updated_at: 2026-12-18
notes: Long-term filter role (medium boost). Cap daily radar GitHub items at
  1-2 fresh, runnable repos with low-to-medium entry barrier and 1-3 hour
  trial scope. Suppress high-star repeat incumbents and deep infra.
```

## 4.1 Commercialization & GTM Teardown Rules

When `Commercialization & GTM Teardown` is active (long-term default), radar
outputs should regularly surface concrete business and distribution mechanics
alongside product and engineering signals.

### Selection Gate

A signal is a strong fit when it provides concrete evidence on at least one of:

- **Pricing & Packaging**: seat vs. usage vs. outcome-based pricing shifts,
  credit/quota bundling, free-to-paid conversion friction, or enterprise tier
  packaging.
- **Vertical GTM & Distribution**: how an AI startup acquires, activates, or
  expands within a specific vertical or workflow (wedge, PLG vs. sales-led,
  channel/ecosystem integration).
- **Retention & Unit Economics**: gross margin pressure from inference costs,
  NRR/churn lessons, enterprise adoption gaps, or measurable 2B ROI.

### Quality Guardrail

- Prefer first-hand founder/operator teardowns, earnings/financial disclosures,
  credible customer case studies, or structured podcast/X threads with numbers.
- Ignore generic "AI will disrupt SaaS" hot takes with no pricing, retention,
  or distribution evidence.

## 4.2 GitHub Practice Fit Rules

When the `GitHub Practice Fit` focus rule is active, treat it as a **GitHub
noise filter** that selects for fresh practice value before historical stars.

### Selection Gate

Keep at most **1-2 GitHub items** in a daily radar shortlist. A GitHub project
should usually match at least two of these traits before inclusion:

- It has an online demo, playground, hosted app, example output, or a very clear
  local quickstart.
- The README lets a non-expert full-stack learner understand the use case and
  first run path within 30 minutes.
- It can be reduced to a 1-3 hour minimum replication scope.
- It can produce a visible artifact, such as a screenshot, small demo, README,
  workflow template, evaluation case, or portfolio page material.
- It creates product insight for an AI PM, not only engineering architecture
  appreciation.
- It exposes a concrete knowledge gap that can become a small engineering
  learning task.

### Downgrade Conditions

Downgrade or suppress GitHub projects when:

- it is a recurring high-star incumbent (e.g. established workflow/chat
  frameworks or general interview guides) with no material new release
- the project is mainly deep infrastructure and cannot be tried or replicated in
  the near term
- the setup requires heavy cloud resources, complex deployment, private models,
  or long configuration before any result is visible
- the README assumes a senior engineer audience and does not provide a clear
  beginner path
- the main value is high stars, trendiness, or architecture admiration, without
  a clear next action for the user
- it cannot become a product, engineering, or paper pool item, or support a
  demo or portfolio artifact within one week

### Required GitHub Recommendation Fields

When a GitHub project is included in the daily radar, weekly execution review,
or monthly review, include these practice-fit fields:

```text
practice_fit: high / medium / low
entry_barrier: low / medium / high
minimum_replication_scope
first_action_within_30_minutes
portfolio_potential
why_it_matches_current_stage
```

Daily annotations may use `practice_fit=unknown` when replication suitability
was unassessed. Only `high` and `medium` qualify for practice-fit ranking.

### Background Source Adaptation

When monthly background sources are scanned under this focus rule:

- Prefer repositories that can be tried, lightly replicated, or turned into a
  small visible artifact.
- Prioritize low-to-medium entry barrier projects with recent commits, releases,
  active issues, readable docs, examples, screenshots, hosted demos, or a clear
  quickstart.
- Use curated lists such as awesome-llm-apps, awesome-mcp-servers,
  Awesome-LLM, awesome-ai-agents, awesome-agents, and
  awesome-ChatGPT-repositories as discovery maps, not proof sources.
- Downgrade high-star projects that are not runnable, have unclear first
  actions, lack recent maintenance, or are useful only for background
  understanding.
- Promote a monthly background-source item only when it can feed next month's
  product, engineering, or paper pool.

## 4.3 Job Interview Proof Rules (Pre-Spring Festival Sprint)

When `Job Interview Proof` is active (through `2027-02-05`), automations should
lightly boost signals that strengthen the user's AI PM interview narrative
without creating homework fatigue or crowding out commercialization and
cross-disciplinary insights.

### Selection Gate (Boost-Only, Non-Exclusionary)

Boost a signal when it clearly supports at least one of these angles:

- **2B AI PM Judgment**: enterprise ROI, workflow integration, security,
  collaboration, permissions, or adoption trade-offs.
- **Eval & AI PM Workflow**: problem framing, model capability boundaries,
  eval design, agent reliability, or launch risk management.
- **1-3 Day Vibe Coding Proof**: a concrete idea or repo that can become a
  small prototype, competitive teardown, or portfolio artifact within 1-3 days.

### Lightweight Output Contract

- **No mandatory 6-field homework block**: do not require filling separate
  multi-field interview forms on every promoted signal.
- **No exclusionary downgrade**: do not penalize commercialization, podcast,
  or neuroscience/cognitive-science signals merely because they are not direct
  job-interview stories.
- **Single light hint**: when a card matches this rule, attach at most one
  short sentence (`面试切入点`) noting how it can be used in an interview
  discussion or 1-3 day proof.
- **Auto-expiration**: after `2027-02-05`, this rule expires automatically and
  no longer adjusts weights.

## 4.4 Independent Weekly Lane: Neuroscience × Psychology Paper Radar

- `prompts/ai-paper-radar.md` runs as a dedicated weekly lane selecting 5
  papers per week (`q-bio.NC` + cognitive psychology, 2-3 neuroscience + 2-3
  psychology/cognitive science) into `state/weekly/paper/YYYY-MM-DD-paper-radar.md`.
- It does **not** compete for daily radar shortlist slots.
- Daily arXiv noise reduction applies only to broad `cs.AI`/`cs.LG`/`cs.CL`
  preprints and must never disable or downgrade the weekly neuroscience ×
  psychology lane.

## 5. How Automations Should Apply Focus Rules

### Daily AI PM Radar

When a matching focus rule is active:

- increase representation of matching source types in the link list
- prefer matching P1 candidates over equally credible non-matching P1 items
- call out matching GitHub or engineering signals in the 30-minute reading pack
- route strong matching items to the appropriate candidate pool
- flag uncertain but relevant items for manual review

The daily radar should still avoid low-quality directories, shallow listicles,
and unverified social claims.

### Weekly Execution Review

When a matching focus rule is active:

- check whether the week's signals support the focus
- promote matching signals into the unified signal pool when justified
- consider matching items for next week's execution card
- explain whether the focus should continue, narrow, pause, or expire

### Demo Recommendation

When a matching focus rule is active:

- prefer demo candidates that match the source type, tags, and pool boost
- select projects that can be replicated in 3-8 hours
- emphasize reusable workflow, README quality, and portfolio value

### Engineering Learning

When a matching focus rule is active:

- derive learning tasks from matching repos, releases, or engineering patterns
- prefer tasks that unblock the current demo or portfolio direction
- keep the weekly task small enough to finish in 2-5 hours

### Monthly Review

When a matching focus rule is active or recently expired:

- evaluate whether the focus produced useful signals, tasks, or artifacts
- recommend continue, lower weight, stop, or turn into a monthly build theme

## 6. Priority Adjustment Rules

A focus rule may upgrade a signal when:

- the signal matches active source types or tags
- the source is Tier 1 or Tier 2
- the signal has recent activity or concrete evidence
- the signal can become a task, demo, memo, or artifact within one week

Upgrade examples:

```text
P2 -> P1:
Matching signal is relevant and credible, but still needs more evidence.

P1 -> P0:
Matching signal is timely, actionable, and connected to current work, portfolio,
or a demo candidate.
```

A focus rule should not upgrade a signal when:

- the source is low quality
- the item has no clear product, engineering, research, or career implication
- the content is duplicate with no new information
- the item cannot support a next action

## 7. Manual Review Requirements

Send a focused signal to manual review when:

- confidence is medium or low
- the priority was upgraded because of a focus rule
- the item may become a demo or portfolio artifact
- the routing decision is ambiguous
- the source is strong but metadata is incomplete

The review UI should show:

```text
Matched focus rule
Original suggested priority
Adjusted priority
Reason for adjustment
Suggested candidate pool
Recommended next action
```

## 8. Editing and Expiration

The user should be able to:

- create a focus rule
- edit its description, scope, tags, and boosts
- pause it without deleting it
- archive it after it is no longer useful
- delete it if it was created by mistake
- set a start and end date
- review its impact weekly

Expired rules should stay visible in history but should not affect future
automation runs.

## 9. Impact Preview

Before saving a focus rule, the UI should preview expected effects.

Example:

```text
Expected impact:
- Daily radar will give more space to GitHub repositories and releases.
- P1 GitHub items with strong activity may be considered for P0.
- Demo recommendation will favor reproducible open-source workflows.
- Engineering learning tasks may be derived from repo patterns.
- Low-confidence GitHub items will still require manual review.
```

## 10. Maintenance Rule

When user priorities change, update this file before updating individual
automation prompts. Automation prompts should reference this file instead of
duplicating focus rules in long prompt bodies.
