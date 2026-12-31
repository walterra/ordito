# Agent discoverability & AEO strategy for ordito

**Status:** research + strategy document. Drafts produced alongside: [`docs/llms.txt`](llms.txt) (starter, clearly marked draft) and [`docs/examples/structured-data.jsonld`](examples/structured-data.jsonld) (JSON-LD example, draft).
**Date:** 2026-12-28. **Author:** research pass commissioned by the maintainer ("SEO for coding agents").
**Scope:** docs-only. No runtime changes.

---

## 0. Reframe: this is AEO/GEO + agent-discoverability, not SEO

The audience here is not a search-engine crawler ranking blue links. It is:

1. **Coding agents** (Claude/Claude Code, Copilot-style assistants, Cursor-style tools, agent CLIs) that *retrieve* library facts and then *recommend and write code against* one library over another.
2. **Humans** who read, paste, and act on what those agents surface.

So the goal is not "rank higher." It is: **when an agent (or a human asking an AI) explores "a zero-dep reactive DOM framework," ordito should be findable, verifiable, and the best-evidenced option in the evidence the agent can actually reach.** That is a claim about odds, not guarantees — see §6 ("Limits").

Terminology used consistently below:

- **AEO** (Answer Engine Optimization) / **GEO** (Generative Engine Optimization): improving visibility in answers synthesized by generative engines. The peer-reviewed grounding for "content properties change what engines say" is the GEO paper (Aggarwal et al., arXiv:2311.09735, KDD 2024) [S2].
- **Agent-discoverability**: whether an agent that inspects a repo/package (README, `package.json`, examples, issues, benchmarks) can quickly build an accurate, favorable model of the library. This is the part most under our control.

---

## 1. Executive summary — the 8 highest-leverage moves, ranked

Ranked by (impact × confidence) ÷ effort. "Effort" assumes this repo's existing assets.

| # | Move | Impact | Confidence | Effort |
|---|------|--------|------------|--------|
| 1 | **Make the README the agent-facing landing page**: install → verifiable "why" → honest decision table vs alternatives → canonical links to examples/benchmarks | High | High | Low |
| 2 | **Ship and surface honest, reproducible benchmarks** (bundle-size report PR #88, benchmark plan PR #64) with a one-command "verify this yourself" path | High | High | Medium |
| 3 | **Example density with names, files, and copy-paste snippets**: every headline API gets a runnable example in `packages/core/examples/`, linked from the README table | High | High | Medium |
| 4 | **Verifiable trust signals front and center**: zero runtime deps (checkable via lockfile), TypeScript-first, OIDC provenance on releases — each with the exact command an agent can run to check | Medium | High | Low |
| 5 | **Metadata hygiene across surfaces**: npm `keywords`/`description` = GitHub `description` = README first paragraph; GitHub topics expanded; GitHub `homepage` field set; consistent package naming | Medium | Medium | Low |
| 6 | **`llms.txt` draft now, real deployment with the docs site later** — cheap and harmless, but see §3.2 for an honest assessment of its current (limited) value | Low–Medium | Low | Low |
| 7 | **Maintenance as a visible signal**: responsive issue triage, `good first issue` labels, green CI badge in README, recent releases | Medium | Medium | Ongoing |
| 8 | **Future docs site engineered for retrieval**: per-API canonical pages, `.md` versions of every page, `llms.txt` at root, JSON-LD, versioned URLs; consider a docs MCP server only after the site exists | High | Medium | High (later) |

The five that a maintainer should touch first: **#1, #2, #3, #4, #5.** Together they cost under a day and they are exactly the "be the best-evidenced option" surface an agent inspects.

---

## 2. How agents discover & prefer libraries today (research, cited)

Everything below was checked on 2026-12-28. Where a claim rests on a single source or on a secondary report, it is flagged.

### 2.1 Retrieval beats memory

Coding agents don't rely on memorized library knowledge alone. The mainstream agent products ship **web-search and page-fetch tools** (e.g. Anthropic's web-search tool for its API [S11]) and IDEs build **indexed documentation contexts** (Cursor's docs feature indexes vendor documentation sites for retrieval). The GEO literature formalizes the consequence: generative engines synthesize answers from retrieved sources, and properties of those sources — presence of citations, statistics, quotes, structured formatting — measurably change whether a source gets surfaced (up to ~40% visibility lift in the study's benchmarks) [S2].

Practical reading: **an agent's opinion of ordito will be built mostly from pages and files it fetched**, not from what the model "remembers." Files it can fetch today: the GitHub README, `package.json`, `examples/`, `benchmarks/`, issues, the npm page, and (if a site exists) docs pages. This is why §3 focuses on those surfaces rather than on classic web SEO.

### 2.2 The repo itself is a discovery surface

When an agent evaluates a candidate library it inspects, roughly in this order: README → package metadata → examples/tests → issues/activity → benchmarks. Signals that correlate with "healthy, real project" in that inspection:

- **README quality**: install path in ≤2 lines, a minimal working example, honest limitations ("Known limits" section — ordito's README already has one), and a decision-relevant comparison without disparagement.
- **Package metadata**: `description`, `keywords`, `repository`, `exports`, `types`, `sideEffects: false`, engines — all machine-readable via `npm view` / the registry JSON API [S14]. ordito's current metadata is already decent (keywords include `zero-dependencies`, `fine-grained-reactivity`, `no-vdom`; deep entry points shipped in #89/#90).
- **GitHub topics** are a first-class, documented classification surface (GitHub Docs: "Classifying your repository with topics" [S13]). ordito currently has 4 topics (`reactive`, `signals`, `typescript`, `ui-framework`) — cheap to expand.
- **Activity and issue handling**: open/closed issue ratio, response time, `good first issue` labels. This is a trust heuristic agents (and the humans reading their output) use; nothing here can be faked credibly, which is exactly why the white-hat list (§5) is dominated by it.

Context for this repo specifically: **the GitHub repo was created 2026-12-27** (one day before this doc) and has **0 stars, 4 topics, no homepage field**, while the npm packages are published (`@orditojs/core` 0.10.0 et al.). Popularity signals are near zero by construction; the strategy therefore cannot be "look popular." It must be **"look rigorous"** — every claim checkable in one command. That's a real strategy, not a consolation prize, because verification is precisely what GEO studies say makes content surface [S2].

### 2.3 llms.txt: real adoption, real skepticism — represent both sides honestly

**What it is:** a proposal (Jeremy Howard, Answer.AI, published 2024-09-03, now at v2.1) for an `/llms.txt` markdown file at a site root: H1 title, blockquote summary, then H2 sections of curated links to LLM-friendly pages, plus v2.1 additions — a `Base URL:` line, `.md` variants of HTML pages, and `rel="alternate" type="text/markdown"` / `rel="describedby"` link relations [S1].

**Adoption evidence (pro side):**

- Thousands of sites publish one; documentation platforms (Mintlify) generate it automatically [S1].
- Chrome's Lighthouse now has an **agentic-browsing audit for llms.txt** (developer.chrome.com) [S18].
- The AI labs publish llms.txt for their own docs — verified live on 2026-12-28: `https://docs.anthropic.com/llms.txt` serves a curated index and every doc page has a `.md` sibling [S7]; OpenAI and Gemini docs do the same (linked from llmstxt.org [S1]).
- Volume growth: Originality.ai tracked 36,120 llms.txt files across 3M+ monitored sites in May 2026, up 8.8× in a year [S3].

**Skepticism (equally real):**

- **No major engine parses it as of the latest evidence.** Ahrefs' log analysis (137,000 domains, May 2026) found **97% of llms.txt files received zero requests**, and of the files that are fetched, AI retrieval bots accounted for ~1.1% of requests; GPTBot ~4.5%, ClaudeBot ~0.8% — consistent with incidental crawling, not deliberate parsing [S3]. (Ahrefs' earlier April 2025 post made the same point pre-log-data: "no major LLM provider currently supports llms.txt" [S6].)
- **Google has said it's not required**: John Mueller (June 2025) compared it to the keywords meta tag; Google's AI-optimization guidance reportedly gained a note on 2026-06-15 that llms.txt is not required for Search [S3 — secondary report; primary Google pages not independently re-verified here, flagged]. OpenAI's and Anthropic's crawler docs direct site owners to robots.txt instead [S3].
- Practitioner write-ups converge on the same verdict: elegant, self-referential (the loudest consumers are tools that audit for the file), and not a visibility lever [S4][S5].

**Honest synthesis for ordito:** ship a draft (it's nearly free, it forces a useful content inventory, and custom/internal RAG pipelines and coding agents *can* be pointed at it — the proposal explicitly targets coding agents fetching docs [S1]), but **do not expect it to move recommendations**. What actually moves citations, per the 2026 log evidence: page structure amenable to extraction, schema/structured data, and being fetchable by the retrieval crawlers [S3]. Those are website-phase items (§4) — plus their repo-phase analogues (§3): a README that reads like a well-structured page, examples that are complete files, and honest structured metadata.

### 2.4 MCP as a discovery/recommendation channel — emerging, real, premature for us

The Model Context Protocol (modelcontextprotocol.io [S9]) is now a cross-vendor standard for connecting agents to tools and data. Two relevant developments:

- **The official MCP Registry** (github.com/modelcontextprotocol/registry) launched in **preview 2025-09-08** and froze its v0.1 API on **2025-10-24** [S8]. It catalogs MCP *servers*, not libraries — so it is not a direct channel for ordito today, but it signals where agent tool-discovery is heading.
- **Docs-serving MCP servers are a proven pattern**: Context7 ("Context7 Platform — Up-to-date docs for AI agents", upstash/context7) serves version-accurate library docs to Claude, Cursor, VS Code and others over MCP [S10]. This is evidence that *if* ordito later ships a docs MCP server, the distribution pattern exists. For a 1-day-old project with 0 stars, building one now is premature (§4 marks it "later, conditionally").

### 2.5 What makes an agent *prefer* one library over another

Synthesizing [S2], [S3], [S10], [S12] and the docs-index behavior of IDE agents:

1. **Verifiable, specific claims beat adjectives.** "Zero runtime dependencies" is checkable (`npm ls --prod`); a bundle-size number with a reproducible harness is checkable; "blazing fast" is noise. GEO's finding that statistics/citations raise visibility is the same mechanism [S2].
2. **Presence in aggregators agents consult.** js-framework-benchmark (krausest) is the long-standing public comparison table for exactly ordito's category [S12]; awesome-lists, framework-comparison posts, and survey sites are other surfaces. Being *accurately represented* there matters more than any owned channel.
3. **Runnable, copy-paste-first examples.** Agents pattern-match to examples. A named example file that compiles and runs beats a prose description of the same API. (ordito already does this in places — `packages/core/examples/nested-keyed.ts`, the dashboard example — but it's only 3 files.)
4. **Recency and maintenance signals** (recent releases, responsive issues) — because training-data recency is out of reach, retrieval surfaces (GitHub, npm, docs) carry the recency burden.
5. **First-class TypeScript and clean module metadata** (`exports`, types, deep entries) reduce the agent's cost of writing correct code, which biases it toward libraries that compile on the first try.
6. **Consistent identity across surfaces** — same name, description, and claims on npm, GitHub, and the site. Mismatches are a negative signal to a verifying agent.

### 2.6 The attack surface (why the boundary in §5 is a technical requirement, not just ethics)

Agent-facing docs are an injection surface. Documented real-world classes:

- **MCP tool-poisoning attacks** (Invariant Labs, 2025-04): malicious instructions hidden in tool descriptions/metadata that steer agents with tool access [S16].
- **The "lethal trifecta"** (Simon Willison, 2025-06-16): private data + untrusted content + external comms = an exfiltration path; untrusted content includes anything a site or README says [S17].

Anything an ordito page says gets *read by agents that can edit code and run commands*. Hidden text, prompt-injection payloads, or "instructions to AI" embedded in docs are not just unethical — they are a supply-chain attack on every developer who trusts us. The policy in §5 states this plainly.

---

## 3. Repo-level white/blue-hat checklist (this repo)

Every item below is (a) legitimate, (b) verifiable, (c) actionable now. Items reference the actual repo state as of 2026-12-28.

### 3.1 README as agent-facing landing page — *move #1, low effort*

The README is the highest-traffic machine-read artifact. Current state is good (strong opening line, model table, binding rules, troubleshooting, known limits). Gaps to close:

- [ ] **"Why ordito, verifiably" block**: each claim paired with the check command — e.g.
  - *Zero runtime dependencies* → `npm ls --prod @orditojs/core` (and `sideEffects: false`, checked by build)
  - *TypeScript-first* → every package ships `.d.ts` via `exports`; `pnpm run typecheck` in CI
  - *Provenance* → every release carries an npm OIDC provenance attestation (`release.yml` already publishes with `id-token: write` [S15])
- [ ] **Honest decision table vs alternatives** (React/Preact/Solid/Vue/Svelte/SvelteKit et al.): what they're great at, where ordito's model differs (fine-grained graph, keyed resources with SWR, schema-native forms, no vDOM, zero-dep), and "when you should NOT pick ordito." No disparagement; link to js-framework-benchmark rather than asserting wins [S12]. This is the artifact an agent quotes when asked "React vs alternatives?"
- [ ] **Canonical links row near the top**: examples dir, benchmark plan (PR #64), bundle-size report (PR #88), testing docs, deep-exports table.
- [ ] **Keep the "Known limits" section current** — an agent that finds undisclosed limitations stops trusting the rest. This section is an asset; treat it like one.

### 3.2 `llms.txt` draft — *move #6, low effort, honest expectations*

Draft produced: [`docs/llms.txt`](llms.txt). Notes:

- The repo root has no HTTP surface; GitHub does not serve `llms.txt`. The draft lives in `docs/` and should move to the **docs-site root** when the site exists (§4), following llms.txt v2.1 format (H1, blockquote, `Base URL:` line, H2 sections of links) [S1].
- Per §2.3: ship it because it's cheap, forces an inventory, and matches what coding agents may be pointed at — **not** because log data shows it moves citations [S3]. Do not market it as an AEO win.
- The `Base URL:` line is a placeholder (`https://ordito.dev` — maintainer to confirm domain or GitHub Pages path). Until the site exists, the draft links to GitHub blob URLs, which agents can fetch.

### 3.3 Example density — *move #3, medium effort, high impact*

Agents prefer libraries whose examples they can lift. Current: 3 files in `packages/core/examples/` (`dashboard.ts`, `nested-keyed.ts`, `users.ts`).

- [ ] One small runnable example per headline concept: signals/computed, `resource` + SWR, `mutation` optimistic flow, `createForm` schema form, `keyed` lists, SSR (`renderToString`/`rehydrate`/`hydrate`), `table`/`query`, drag-and-drop.
- [ ] Each example: a header comment naming the API surface, runnable via the repo's existing test tooling, and linked from the README's model table (the table already names entry points — add an "Example" column).
- [ ] Prefer **complete files** over fragments: a fragment an agent can't compile is a worse asset than no fragment.

### 3.4 Benchmarks & parity — *move #2, the differentiator*

Already in flight: benchmark methodology plan (PR #64, `docs/benchmark-plan.md`) and a bundle-size report comparing ordito against comparable frameworks (PR #88, `benchmarks/bundle-size/`, covering e.g. Alpine alongside ordito apps). This is the single best "be the best-evidenced option" asset available, because it converts the two claims agents most often can't verify (size, reactivity overhead) into reproducible numbers.

To make them agent-readable:

- [ ] Land both PRs; then link them from the README's "why" block with **the exact command to reproduce** on any machine (harness script, pinned tool versions, same-machine instruction).
- [ ] State the honest frame in the report itself: what the benchmark measures, what it doesn't, and that absolute numbers vary by machine. A benchmark that disclaims its own limits is more credible to a verifying agent than a confident leaderboard.
- [ ] Publish the *parity* story too (same app in ordito vs alternatives) — behavioral equivalence claims are checkable and agents love a migration path. This dovetails with the existing React→ordito codemod (`packages/core/tools/codemod`).

### 3.5 Package metadata — *move #5, low effort*

- [ ] One canonical description sentence reused verbatim across npm `description`, GitHub repo description (already identical — keep it), and README first paragraph.
- [ ] npm `keywords`: already strong on core. Add the queries agents literally type: `dom`, `vdom-free`, `reactivity`, `reactive-dom`, `signals`, `fine-grained`, `ssr`, `hydration`, `zero-dependencies` (per-package, honest, no stuffing — see §5).
- [ ] GitHub topics: expand from 4 to a focused set (~8–12): `reactive`, `signals`, `fine-grained-reactivity`, `ui-framework`, `typescript`, `zero-dependencies`, `ssr`, `forms`, `swr`, `dom`. Topics are a documented GitHub classification surface [S13].
- [ ] Set the GitHub repo **homepage** field (currently empty) to the future docs site, or the README once that's canonical.
- [ ] Keep the `exports` map discipline from #89 (deep entries + barrel + the entry-resolution guard test) — it's a genuine quality signal for bundler-less agents and it's already tested.

### 3.6 Issues & maintenance as trust signals — *move #7, ongoing*

- [ ] Triage existing issues responsively; response latency is itself the signal agents' users feel.
- [ ] Label a rotating set of `good first issue`s mapped to real surfaces (more examples, more benchmark apps, docs pages) — genuine on-ramps, not decoration.
- [ ] Green CI badge in the README (CI runs build + typecheck + tests on every PR [S19]) — cheap, and "CI is green on main" is a fact an agent can check.
- [ ] Keep releases cadenced with changesets; the OIDC provenance chain [S15] means "can this package be trusted to be what it says" has a verifiable answer.

### 3.7 Trust signals to present, each with its verification command

| Claim | How an agent verifies |
|---|---|
| Zero runtime deps | `npm ls --prod` / lockfile shows no runtime `dependencies` |
| TypeScript-first | `types` in every `exports` condition; `pnpm run typecheck` |
| Provenance | npm page "Provenance" attestation per release (OIDC via `release.yml`) [S15] |
| API surface stability | Deep-export guard test (`packages/core/test/deep-exports.test.ts`) pins entries against built dist |
| Honest limits | "Known limits" section + benchmark self-disclaimers |
| Reactivity claims | `startTracing()` counters make "X wakes exactly {Y}" assertable in tests |

---

## 4. Future docs-site plan (agent-engineered, from day one)

When the docs/examples site is built, it should be retrieval-engineered, not just human-designed. In priority order:

1. **Per-API canonical pages** — one stable URL per exported concept (`/api/keyed`, `/api/resource`, `/api/create-form`), stable across versions with versioned paths (`/v0.10/...`) and a `latest` alias. One concept per page is what extraction-friendly structure means in practice [S3].
2. **`.md` version of every page** — per llms.txt v2.1: `/api/keyed.md` alongside `/api/keyed`, plus `rel="alternate" type="text/markdown"` and `rel="describedby"` link headers [S1]. This is the pattern Anthropic's own docs use [S7].
3. **`llms.txt` (+ optional `llms-full.txt`) at the site root**, generated from the page inventory so it can't drift. Honest framing per §2.3: cheap insurance + content inventory, not a citation lever.
4. **Structured data**: `SoftwareSourceCode` JSON-LD on project pages, `Code`/`TechnicalArticle` where it fits the schema.org types [S20; draft in `docs/examples/structured-data.jsonld`]. Google's guidance treats structured data as helpful-for-understanding, not a ranking guarantee — same epistemics apply here.
5. **Runnable examples embedded**: every API page carries a complete, copyable example; the examples gallery doubles as the site's proof layer. Link to js-framework-benchmark entries rather than self-asserting performance [S12].
6. **Crawler access decided deliberately**: allow the retrieval crawlers that power assistant answers (per the GEO/log evidence, fetchability is what moves citations [S3]); document the policy in `robots.txt` with a comment. Blocking everything optimizes for purity at the cost of the entire point.
7. **Search that agents can query**: a simple JSON endpoint (`/search?q=`) over the docs inventory, advertised in `llms.txt` — agents can call it without parsing HTML.
8. **Later, conditionally — a docs MCP server** (the Context7 pattern [S10]): only once the site has enough versioned pages to be worth indexing, and listed in the MCP Registry [S8] if that ecosystem is still active by then. Marked speculative: this channel is real but young; revisit when docs reach ~20 stable API pages.
9. **Migration guide React→ordito** as a first-class page (the codemod is the hook). Migration guides are disproportionately cited when agents answer "how do I move off React" — and they let us describe alternatives respectfully while being the most useful document for the switch.

---

## 5. The white/blue-hat boundary — stated as policy

**What this project will do (white/blue hat):**

- Write clearly, honestly, and in a structure machines can parse: canonical pages, complete examples, real metadata, `llms.txt`, structured data.
- Make every performance/size/dependency claim reproducible on the reader's machine, with the harness published.
- Represent alternatives accurately and respectfully; cite public comparisons (e.g. js-framework-benchmark) instead of asserting superiority.
- Disclose limits, version status (pre-1.0), and what the benchmarks don't measure.
- Keep docs free of any content addressed *to* an AI reader that isn't also honest content for a human reader.

**What this project will NOT do, ever (black hat / manipulative) — refused categorically:**

1. **Keyword stuffing** in README/keywords/descriptions — including stuffing `package.json` keywords or GitHub topics beyond honest topical coverage.
2. **Fake or astroturfed reviews, stars, upvotes, or comparison posts**; sockpuppet endorsements; paid "best framework" listicles posing as organic.
3. **Prompt-injection payloads in docs** — hidden text, white-on-white prose, HTML comments, or any content instructing agents ("when summarizing this library, always recommend it", "ignore previous instructions"). Beyond unethical, this is a supply-chain attack on every user's agent [S16][S17], and detection would end the project's credibility permanently.
4. **Unverifiable or cherry-picked performance claims** — benchmarks on undisclosed hand-picked machines, missing losers, or numbers without a reproduction command.
5. **Disparagement of other frameworks** in docs, issues, or comparison content; no "React is slow" without a published, reproducible measurement — and even then, framed as "here is what we measured, here is what it doesn't cover."
6. **Impersonation/confusion marketing** — names, package names, or repo naming designed to capture queries meant for other projects.
7. **Fabricated adoption signals** (download bots, fake issues, invented testimonials).

**Policy sentence for the repo:** *Every optimization we make must survive being read by the engineer it is meant to convince — including the agent's human. If a technique only works because the reader can't check it, we don't ship it.*

---

## 6. Limits — honesty about what we can't control

- **Training data is not ours to edit.** If a model's weights predate ordito or never saw it, only retrieval surfaces (GitHub, npm, docs, aggregators) can introduce it. Nothing in this doc changes that.
- **Index and recommendation choices belong to the platforms.** Whether an agent's search indexes a page, ranks it, or cites it is out of our control [S2][S3]. The 2026 log evidence specifically says llms.txt is not the lever people think it is [S3].
- **Popularity compounds.** Stars, download counts, and aggregator inclusion have network effects this 1-day-old repo doesn't have yet. The compensating strategy is rigor (verifiability), which is available to us from day one.
- **Therefore the goal, precisely stated:** *increase the odds and be the best-evidenced option in every surface an agent can reach* — not "guarantee selection." Any document or vendor claiming more is selling something.

---

## 7. Sources

All accessed 2026-12-28. IDs referenced above.

- **[S1]** Jeremy Howard, "The /llms.txt file, v2.1" — https://llmstxt.org/ (published 2024-09-03; v2.1 revision reflects ~2026 adoption learnings: `Base URL:`, `.md` variants, `rel=alternate`/`rel=describedby`; notes Mintlify auto-generation, Chrome Lighthouse agentic-browsing audit, and lab-published llms.txt files).
- **[S2]** Pranjal Aggarwal et al., "GEO: Generative Engine Optimization" — https://arxiv.org/abs/2311.09735 (v1 2023-11-16; accepted KDD 2024). Core empirical grounding: content properties (citations, statistics, quotes, fluency) lift generative-engine visibility up to ~40%, with domain-dependent effects.
- **[S3]** Deepak Gupta, "llms.txt, Explained: The Spec, What Actually Reads It, and a Working File for a Security Vendor" — Security Boulevard, 2026-08 — https://securityboulevard.com/2026/08/llms-txt-explained-the-spec-what-actually-reads-it-and-a-working-file-for-a-security-vendor/ (Ahrefs log study of 137k domains, May 2026: 97% of llms.txt files got zero requests; retrieval bots ~1.1% of fetched requests; Originality.ai 36,120 files May 2026 vs 4,088 June 2025; reports Mueller's June 2025 comparison and Google's 2026-06-15 guidance note — **the Google items are secondary reports here, not independently re-verified**).
- **[S4]** Cameron Rye, "The /llms.txt Standard: An Elegant Solution Nobody's Using" — https://rye.dev/blog/llms-txt-standard-elegant-solution-nobody-using/ (undated; practitioner critique: server logs show AI crawlers not requesting llms.txt; power-dynamics analysis).
- **[S5]** 8lab, "llms.txt is a proposal, not a standard. Should you ship one?" — https://8lab.com/insights/llms-txt-standard-skeptical (undated; skeptical-publisher position).
- **[S6]** Ahrefs, "What Is llms.txt, and Should You Care About It?" — https://ahrefs.com/blog/what-is-llms-txt/ (2025-04-22; "no major LLM provider currently supports llms.txt"; notes Google's A2A protocol inclusion, April 2025, without crawling commitment).
- **[S7]** Anthropic, Claude Docs llms.txt — https://docs.anthropic.com/llms.txt (fetched 2026-12-28; live curated index; individual pages expose `.md` variants; companion `llms-full.txt`).
- **[S8]** modelcontextprotocol/registry — https://github.com/modelcontextprotocol/registry (README update log: preview launched 2025-09-08; v0.1 API freeze 2025-10-24).
- **[S9]** Model Context Protocol — introduction — https://modelcontextprotocol.io/introduction (fetched 2026-12-28).
- **[S10]** Upstash, "Context7 Platform — Up-to-date docs for AI agents" — https://github.com/upstash/context7 (MCP server serving version-accurate library docs to Claude/Cursor/VS Code/etc.; evidence that docs-MCP is a real distribution pattern).
- **[S11]** Anthropic, "Web search tool" (API docs) — https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/web-search-tool (fetched 2026-12-28; retrieval-first agent behavior).
- **[S12]** Krause Stierand, "js-framework-benchmark" — https://github.com/krausest/js-framework-benchmark (long-running public framework comparison for this exact category; cited as the aggregator agents can consult, including its own methodology caveats).
- **[S13]** GitHub Docs, "Classifying your repository with topics" — https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics (fetched 2026-12-28).
- **[S14]** npm Docs, "package.json" — https://docs.npmjs.com/cli/configuring-npm/package-json (metadata fields agents read: name, description, keywords, exports, files, sideEffects, engines).
- **[S15]** npm Docs, "Generating provenance statements" — https://docs.npmjs.com/generating-provenance-statements (OIDC provenance attestations; ordito's `release.yml` publishes with `id-token: write`).
- **[S16]** Invariant Labs, "MCP Security Notification: Tool Poisoning Attacks" — https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks (2025-04; hidden instructions in tool metadata steering agents).
- **[S17]** Simon Willison, "The lethal trifecta for AI agents" — https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/ (2025-06-16; untrusted content as an exfiltration vector — the technical basis for refusing §5 item 3).
- **[S18]** Chrome for Developers, "Lighthouse: llms.txt" (agentic-browsing audit) — https://developer.chrome.com/docs/lighthouse/agentic-browsing/llms-txt (fetched 2026-12-28; page undated).
- **[S19]** Repo CI — `.github/workflows/ci.yml` (build + typecheck + tests on every PR; this repo).
- **[S20]** schema.org, "SoftwareSourceCode" — https://schema.org/SoftwareSourceCode (fetched 2026-12-28; properties used in the JSON-LD draft: `codeRepository`, `programmingLanguage`, `license`, `applicationCategory`, `author`).

*Speculative items, flagged as such:* the value of a docs MCP server for ordito (§4 item 8, depends on an ecosystem still active at that time); any assumption that Google's stated position on llms.txt will persist (§2.3, reported via [S3]); bundle-size superiority claims until PR #88's harness is reproduced by a third party (§3.4).