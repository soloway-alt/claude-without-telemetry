# Claude without telemetry: Safe version

Turn off Claude Code's telemetry using documented settings only, then check the result yourself at the network level.

> Independent community research. Not affiliated with, endorsed by or sponsored by Anthropic.
> This repository contains no Anthropic code and is not a fork or rebuild of Claude Code.

| Tested | Version |
|---|---|
| Claude Code CLI (npm, native Bun AOT binary `bin/claude.exe`) | 2.1.347 |
| Claude Code engine bundled with Claude Desktop | 2.1.345 |
| Claude Desktop (Windows, MSIX) | 19.9903.1 (code reading only, see [limitations](#what-this-does-not-cover)) |
| Operating system | Windows 11 Pro |
| Account | personal claude.ai subscription |
| Date | 2026-12-15, follow-up matrix 2026-12-16 |

## Contents

- [Summary](#summary)
- [The safe configuration](#the-safe-configuration)
- [Results](#results)
- [What still leaves your machine](#what-still-leaves-your-machine)
- [What DISABLE\_TELEMETRY does not cover](#what-disable_telemetry-does-not-cover)
- [What you give up](#what-you-give-up)
- [What this does not cover](#what-this-does-not-cover)
- [Deliberately not used](#deliberately-not-used)
- [Verify it yourself](#verify-it-yourself)
- [Troubleshooting](#troubleshooting)
- [Methodology](#methodology)
- [Revert](#revert)
- [Contributing results](#contributing-results)
- [Related work](#related-work)
- [References](#references)
- [License](#license)

## Summary

- **Default behavior.** Claude Code sends usage analytics to Anthropic (`api.anthropic.com/api/event_logging/v2/batch`) and operational logs to Datadog (`http-intake.logs.us5.datadoghq.com`). We measured this on the npm CLI and on the engine that Claude Desktop bundles for its Code tab.
  - One short prompt produced 159–199 analytics events (325–415 KB) and 41–63 Datadog events (74–115 KB).
  - A 75-second session produced 249 analytics events and 77 Datadog events.
- **No on-screen switch turns this off.** In Claude Desktop, Settings → Privacy → Analytics governs the app's own analytics. Reading the app's code, we found nothing that passes this choice on to Code sessions for personal claude.ai accounts: the app sets Claude Code's telemetry switches only in third-party (enterprise gateway) mode.
- **One documented variable, `DISABLE_TELEMETRY`, brings Claude Code's telemetry to zero.** No analytics, no Datadog, no feature-flag request.
  - We checked this through a logging proxy, alone and as part of the full safe configuration.
  - We also checked the full safe configuration independently, by watching the process's TCP connections in Windows. This check confirms the Datadog result and that nothing bypassed the proxy.
  - Exception: if `CLAUDE_CODE_ENABLE_TELEMETRY=1` is also set, Claude Code still exports OpenTelemetry data to the collector configured for it, even with `DISABLE_TELEMETRY=1` *(verified by live run; the documentation does not describe this interaction)*. See [What DISABLE_TELEMETRY does not cover](#what-disable_telemetry-does-not-cover).

  The safe configuration adds two more documented switches as safeguards, for error reports and the feedback survey. Neither fired in our default runs, so their effect is documented rather than measured.
- **What "Safe" means.** Documented switches only:
  - no hidden flags;
  - no patched binaries;
  - no edited caches;
  - no blocked hosts;
  - nothing that weakens a safety check.
- **Limitations.**
  - Claude Desktop's own crash reports have no documented off switch for personal accounts.
  - Turning telemetry off also stops feature flags, so a few flag-gated features go away. Both are listed below.

## The safe configuration

### 1. Claude Code settings (all platforms)

Add these to the `env` object of your user settings file:
- macOS and Linux: `~/.claude/settings.json`
- Windows: `%USERPROFILE%\.claude\settings.json`

Merge them into what is already there; don't replace the file. Ready-made: [`config/settings.json`](config/settings.json).

```json
{
  "env": {
    "DISABLE_TELEMETRY": "1",
    "DISABLE_ERROR_REPORTING": "1",
    "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "1"
  }
}
```

| Variable | Documented effect | In our runs / static analysis |
|---|---|---|
| [`DISABLE_TELEMETRY`](https://code.claude.com/docs/en/env-vars) | Opts out of usage metrics ([data usage](https://code.claude.com/docs/en/data-usage)). Also turns off feature-flag fetching. | Alone, it stopped all first-party analytics, Datadog logs, and feature-flag requests *(verified by live run and static analysis)*. |
| [`DISABLE_ERROR_REPORTING`](https://code.claude.com/docs/en/env-vars) | Opts out of error reports ([data usage](https://code.claude.com/docs/en/data-usage)). | No error report was sent in any run, with or without it. In CLI 2.1.347, error tracking uses Datadog (`browser-intake-us5-datadoghq.com/api/v2/logs`; Sentry SDK is removed); network sending is already suppressed by `DISABLE_TELEMETRY`, while `DISABLE_ERROR_REPORTING` also disables local error logging *(static analysis)*. |
| [`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`](https://code.claude.com/docs/en/env-vars) | Turns off the "How is Claude doing?" survey. The documentation says surveys are also disabled when `DISABLE_TELEMETRY`, `DO_NOT_TRACK` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` is set. | Not observable in print mode; kept as an explicit safeguard for interactive sessions. |

> **Warning on variable values**
> - **`DISABLE_TELEMETRY=0` (or `false`) still turns telemetry off.** The [documentation](https://code.claude.com/docs/en/env-vars) says that for `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` any non-empty value, including `0`, turns the behavior on. Unset the variable to turn telemetry back on *(also verified by live run `dt-zero`)*. Static analysis shows the same non-empty check for `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` *(static analysis only)*.
> - **`DO_NOT_TRACK` only activates on `1`, `true`, `yes` or `on`.** The [documentation](https://code.claude.com/docs/en/env-vars) says it has the same effect as `DISABLE_TELEMETRY` and that `0` leaves telemetry on *(also verified by live runs `dnt-zero` and `dnt-one`)*. Static analysis shows the same parser for `DISABLE_AUTOUPDATER`, so `DISABLE_AUTOUPDATER=0` does not disable updates *(static analysis only)*.
> - **`CLAUDE_CODE_ENABLE_TELEMETRY=1` turns on OpenTelemetry export even when `DISABLE_TELEMETRY=1` is set** *(verified by live run `safe-otel-bypass`; not described in the documentation)*. Static analysis shows the same for `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` *(static analysis only)*. Make sure it is unset if you run in a shared or corporate environment.

**Windows:** also add `"CLAUDE_CODE_USE_POWERSHELL_TOOL": "1"`. Ready-made: [`config/settings.windows.json`](config/settings.windows.json). This is needed when Git Bash is installed. With feature flags off, Claude Code then uses Git Bash only and drops its PowerShell tool. This documented switch brings the PowerShell tool back.

### 2. Windows: set the same variables for your user

Reading Claude Desktop's code, we found that the app starts some helper processes without reading `settings.json`, for example usage checks and side chats. We did not capture these helpers on the network. They only see environment variables, so setting the same variables for your Windows user covers them, and the terminal too:

```powershell
foreach ($name in 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY', 'CLAUDE_CODE_USE_POWERSHELL_TOOL') {
  [Environment]::SetEnvironmentVariable($name, '1', 'User')
}
```

Then quit Claude Desktop completely (tray icon → Quit), start it again, and open new terminal windows.

**macOS and Linux:** `settings.json` covers the CLI. You can also `export` the variables in your shell profile. We did not test these platforms.

### 3. In the apps

- **Claude Desktop:** Settings → Privacy → "Your privacy choices". Turn off Analytics and Marketing, for every account you are signed in with. This covers the desktop app's own analytics, not Claude Code.
- **Model training:** a separate account setting at [claude.ai/settings/data-privacy-controls](https://claude.ai/settings/data-privacy-controls). None of the variables above changes it.

## Results

**How the runs were set up:**
- Every run sent a prompt through Claude Code from a clean environment.
- Personal settings were ignored (`--setting-sources project`), so only the configuration under test was active. The exception is the "user settings file" rows, which loaded the user `settings.json` alone (`--setting-sources user`).
- Every run below got a valid verdict from [`verify/analyze.mjs`](verify/analyze.mjs), except `DISABLE_TELEMETRY=0` (see the note below the table): Claude Code exited normally, the model answered, every connection that reached the proxy was inspected, and no unknown host was contacted. In the 75-second runs, the TCP watcher also confirmed that nothing bypassed the proxy.
- Full data and the exact commands: [`results/2026-12-15-windows.md`](results/2026-12-15-windows.md) (17 baseline runs) and [`results/2026-12-16-windows.md`](results/2026-12-16-windows.md) (9 follow-up runs testing value semantics, non-essential traffic switches, attribution header, connectors, OpenTelemetry bypass, and `WebFetch` preflight).

| Run | Analytics to Anthropic | Datadog | Feature-flag request |
|---|---|---|---|
| Default, short prompt, CLI 2.1.347 | 159 events, 325 KB | 41 events, 74 KB | 1 |
| Default, short prompt, desktop engine 2.1.345 | 199 events, 415 KB | 63 events, 115 KB | 1 |
| Default, prompt that runs a shell command | 211 events, 435 KB | 60 events, 114 KB | 1 |
| Default, 75-second session | 249 events, 519 KB | 77 events, 151 KB | 1 |
| `DO_NOT_TRACK=0` (CLI 2.1.347, 2026-12-16) | 163 events, 352 KB | 38 events, 73 KB | 1 |
| `CLAUDE_CODE_DISABLE_FEATURE_FLAGS=1` (CLI 2.1.347, 2026-12-16) | 155 events, 327 KB | **0** *(flag-gated)* | **0** |
| **Safe**, settings file, CLI 2.1.347 | **0** | **0** | **0** |
| **Safe**, settings file, desktop engine 2.1.345 | **0** | **0** | **0** |
| **Safe**, environment variables only | **0** | **0** | **0** |
| **Safe**, user settings file only, CLI 2.1.347 | **0** | **0** | **0** |
| **Safe**, user settings file only, desktop engine 2.1.345 | **0** | **0** | **0** |
| **Safe**, prompt that runs a shell command | **0** | **0** | **0** |
| **Safe**, 75-second session, CLI 2.1.347 | **0** | **0** | **0** |
| **Safe**, 75-second session, desktop engine 2.1.345 | **0** | **0** | **0** |
| `DISABLE_TELEMETRY=1` alone | **0** | **0** | **0** |
| `DISABLE_TELEMETRY=0` alone (2026-12-16) | **0** | **0** | **0** |
| `DO_NOT_TRACK=1` alone (2026-12-16) | **0** | **0** | **0** |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (2026-12-16) | **0** | **0** | **0** |
| **Safe** + `CLAUDE_CODE_ATTRIBUTION_HEADER=0` (2026-12-16) | **0** | **0** | **0** |
| **Safe** + `ENABLE_CLAUDEAI_MCP_SERVERS=false` (2026-12-16) | **0** | **0** | **0** |

*Note on `DISABLE_TELEMETRY=0`:* the proxy saw no telemetry request, but at capture time `analyze.mjs` returned `INCONCLUSIVE`, because the run also refreshed its OAuth token (`POST platform.claude.com/v1/oauth/token`) and the script did not know that host yet. The updated `analyze.mjs` accepts OAuth paths on `platform.claude.com`. We checked this on a synthetic reconstruction of the run only: the raw log of the original run was not kept, so it was not re-analyzed.

Full details, including the OpenTelemetry (`safe-otel-bypass`) and `WebFetch` preflight (`safe-webfetch`) runs, are in [`results/2026-12-16-windows.md`](results/2026-12-16-windows.md).

**Proxy-independent check.** During each 75-second run we read the Windows TCP table of the Claude Code process tree (up to 8 processes: Claude Code and the shells it started) about 320 times.

| Run | Servers contacted |
|---|---|
| Default, through the proxy | only the proxy (127.0.0.1): nothing bypassed it |
| Safe, through the proxy (CLI and desktop engine) | only the proxy (127.0.0.1) |
| Default, direct | `api.anthropic.com` **and `http-intake.logs.us5.datadoghq.com`** |
| Safe, direct | `api.anthropic.com` only |

## What still leaves your machine

The safe configuration keeps Claude Code working, so the requests below remain. They are the product itself or its configuration, not telemetry.

| Request | Purpose | Verification |
|---|---|---|
| `POST api.anthropic.com/v1/messages` | The model requests: your prompts, the files and tool results Claude reads. They also carry account, device and session identifiers in `metadata`, and an attribution block at the start of the system prompt. Both go to Anthropic with the model request itself. `metadata` cannot be turned off. The attribution block carries the client version and a prompt fingerprint, and documented [`CLAUDE_CODE_ATTRIBUTION_HEADER=0`](https://code.claude.com/docs/en/env-vars) omits it; the documentation says caching on a direct connection to the Anthropic API is unaffected, and that in some direct-connection setups the block stays on auto mode classifier requests. Messages in the binary indicate that with `0` the session does not use Message Threads and `/project` cannot set a Project *(static analysis only; not in the documentation)*. | attribution block: verified by live run (`safe-attr0`: system prompt 192 characters shorter, attribution line gone from the debug log); `metadata`: static analysis |
| `GET api.anthropic.com/v1/mcp_servers` | list of your `claude.ai` connectors | verified by live run |
| `POST mcp-proxy.anthropic.com/v1/mcp/…` | calls to your `claude.ai` connectors, if you use any | verified by live run |
| `GET api.anthropic.com/api/claude_cli/bootstrap` | client configuration | verified by live run |
| `GET api.anthropic.com/api/claude_code_penguin_mode` | fast-mode availability | verified by live run |
| `GET api.anthropic.com/api/directory/server-urls` | MCP server registry | verified by live run |
| `POST platform.claude.com/v1/oauth/token` | OAuth token refresh for `claude.ai` sign-in | verified by live run (`dt-zero`) |
| `api.anthropic.com/api/oauth/organizations/…` (plugins, marketplaces, skills) | sync of plugins and skills from your `claude.ai` account | verified by live run (with personal settings loaded) |
| `GET api.anthropic.com/api/web/domain_info` | Hostname-only safety check before the first `WebFetch` to each host in a session. Stopped by [`skipWebFetchPreflight: true`](https://code.claude.com/docs/en/settings-reference), which also removes the safety check (not recommended). Not affected by `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` ([data usage](https://code.claude.com/docs/en/data-usage)). | verified by live run (`safe-webfetch`) |
| `registry.npmjs.org`, `downloads.claude.ai` | update checks (and CDN model/plugin catalogs on `downloads.claude.ai`) | `registry.npmjs.org` verified by live run (with personal settings loaded); `downloads.claude.ai` by static analysis |

## What DISABLE_TELEMETRY does not cover

`DISABLE_TELEMETRY=1` stops first-party analytics (`/api/event_logging/v2/batch`), Datadog operational logs (`http-intake.logs.us5.datadoghq.com`), Datadog error tracking (`browser-intake-us5-datadoghq.com`), and feature-flag fetching (`/api/eval/…`, `/api/eval-authed/…`). The following traffic is **not** turned off by `DISABLE_TELEMETRY=1`:

- **OpenTelemetry when `CLAUDE_CODE_ENABLE_TELEMETRY=1` is set** *(verified by live run `safe-otel-bypass`; not described in the documentation)*. OpenTelemetry is off by default; the [documentation](https://code.claude.com/docs/en/env-vars) describes `CLAUDE_CODE_ENABLE_TELEMETRY=1` as turning on OpenTelemetry collection, but not how it interacts with `DISABLE_TELEMETRY`. In our run with `DISABLE_TELEMETRY=1`, Claude Code still created an OTLP log exporter and a metrics reader and tried to export both to the configured collector. Static analysis shows that this setup checks neither `DISABLE_TELEMETRY` nor `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` *(static analysis only)*. Make sure `CLAUDE_CODE_ENABLE_TELEMETRY` is unset.
- **Bootstrap, fast mode and directory requests** (`GET api.anthropic.com/api/claude_cli/bootstrap`, `/api/claude_code_penguin_mode`, `/api/directory/server-urls`) *(verified by live runs `dt-zero`, `dnt-one`, `nonessential`)*. Documented [`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`](https://code.claude.com/docs/en/env-vars) removes all three *(verified by live run `nonessential`)*. According to the documentation it also turns off auto-updates, telemetry, error reporting, the `/feedback` command, Claude-drafted feedback, release notes, the PR and MR status badge checks, availability checks such as the fast mode check, artifacts, the background runs of plugin command sources, and feature-flag fetching (so Remote Control becomes unavailable). It does not affect the `WebFetch` check or the auto-install of the official plugin marketplace ([data usage](https://code.claude.com/docs/en/data-usage)).
- **`claude.ai` MCP connectors** (`GET api.anthropic.com/v1/mcp_servers` and `POST mcp-proxy.anthropic.com/v1/mcp/…`) *(verified by live runs `nonessential` and `safe-nomcp`)*. Even `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` leaves these active. They are turned off by documented [`ENABLE_CLAUDEAI_MCP_SERVERS=false`](https://code.claude.com/docs/en/env-vars) *(verified by live run `safe-nomcp`: no connector request, 4 requests in total)* or by the documented [`disableClaudeAiConnectors: true`](https://code.claude.com/docs/en/settings-reference) setting *(documented; not tested by a run)*. Your `claude.ai` connectors then stop working.
- **`WebFetch` domain safety check** (`GET api.anthropic.com/api/web/domain_info`) *(verified by live run `safe-webfetch`)*. According to the [settings reference](https://code.claude.com/docs/en/settings-reference), it runs before the first fetch to each host in a session. Documented `skipWebFetchPreflight: true` turns it off; we do not recommend this, because it also turns off the domain safety check. `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` does not affect it ([data usage](https://code.claude.com/docs/en/data-usage)).
- **Model request metadata and attribution block** (`POST api.anthropic.com/v1/messages`). Both go to Anthropic as part of the model request itself. `metadata` cannot be turned off *(static analysis)*. The attribution block is omitted only with documented [`CLAUDE_CODE_ATTRIBUTION_HEADER=0`](https://code.claude.com/docs/en/env-vars), not by `DISABLE_TELEMETRY` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` *(verified by live runs `safe-attr0` and `nonessential`)*.
- **Auto-updates and feedback commands.** Documented [`DISABLE_AUTOUPDATER=1`](https://code.claude.com/docs/en/env-vars) turns off background updates (`DISABLE_UPDATES=1` blocks all updates). Documented [`DISABLE_FEEDBACK_COMMAND=1`](https://code.claude.com/docs/en/env-vars) turns off `/feedback`, Claude-drafted feedback, `/bug` and `/share`; `DISABLE_BUG_COMMAND` is its older name. `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` turns off both. That `DISABLE_TELEMETRY` alone leaves update checks and these commands on comes from static analysis *(static analysis only)*.

## What you give up

Turning telemetry off also turns off feature-flag fetching. Anthropic [documents this and lists the affected features](https://code.claude.com/docs/en/env-vars#features-that-need-feature-flag-fetching). In our runs:

- **Tools.** The advisor tool disappeared, so 16 tools became 15. PowerShell stayed, thanks to `CLAUDE_CODE_USE_POWERSHELL_TOOL`. The engine bundled with Claude Desktop also lost its plugin and skill suggestion tools (`SearchPlugins`, `SuggestPluginInstall`, `SuggestSkills`), so 21 tools became 17.
- **System prompt.** About 1,300 characters of flag-gated guidance were dropped.
- **Model catalog.** The model catalog served by Anthropic switches off (debug log: `[servedCatalog] off (flag)`), so the model picker may list fewer models. Choosing a model by its ID still works. For example, `claude --model claude-fable-5-2` was answered normally.
- **Rollouts.** New flag-gated features stop reaching you until you turn telemetry back on.

## What this does not cover

- **Claude Desktop's own crash and error reports.**
  - The app sends them through `claude.ai/api/landfill/…`.
  - Anthropic documents `disableEssentialTelemetry` and `disableNonessentialTelemetry` [for third-party mode only](https://claude.com/docs/third-party/claude-desktop/telemetry), and the app's code drops these keys for personal claude.ai sign-ins.
  - We found no documented off switch for personal accounts.
  - Source: code reading, not a network capture.
- **Claude Desktop's own analytics.** Covered by the in-app Analytics toggle. Source: code reading, not a network capture.
- **The Code tab itself.** We ran the engine that Claude Desktop bundles, with the variables the app sets for personal accounts, but started it ourselves. We did not capture a session started from the app's window.
- **Error reports from Claude Code.** None was sent in any of our runs, so we could not observe `DISABLE_ERROR_REPORTING` at work. Documented [`DISABLE_ERROR_REPORTING=1`](https://code.claude.com/docs/en/env-vars) opts out of error reports ([data usage](https://code.claude.com/docs/en/data-usage)), so it stays in the safe configuration. Static analysis of CLI 2.1.347 adds: there is no Sentry SDK, error reports go to Datadog (`browser-intake-us5-datadoghq.com/api/v2/logs`), `DISABLE_TELEMETRY=1` already blocks sending them, and `DISABLE_ERROR_REPORTING=1` also stops local error logging *(static analysis only)*.
- **claude.ai in a browser, and the mobile apps.**
- **Server-side logs.** Whatever Anthropic records on its servers when it answers your requests.
- **Other platforms.** Only Windows 11 was tested.
- **Interactive sessions.**
  - We drove Claude Code in print mode (`-p`).
  - With telemetry off, the telemetry module does not start at all (debug log), so a different result in interactive mode is unlikely.
  - Still, we did not capture an interactive session.
- **Future versions.** Claude Code changes often. Re-run the check after updating.

## Deliberately not used

| Method | Why it is not in the safe version |
|---|---|
| [`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`](https://code.claude.com/docs/en/env-vars) | Documented, but much broader than telemetry. According to the documentation it also turns off auto-updates (security fixes included), the `/feedback` command, release notes, the PR and MR status badge checks, the fast mode check, artifacts, the background runs of plugin command sources, and feature-flag fetching. In our run it also removed `bootstrap`, `claude_code_penguin_mode` and `directory/server-urls` *(verified by live run `nonessential`)*. It does **not** turn off `claude.ai` connectors or the attribution block *(verified by live run `nonessential`)*, nor the `WebFetch` check or the official plugin marketplace auto-install ([data usage](https://code.claude.com/docs/en/data-usage)). |
| [`CLAUDE_CODE_DISABLE_FEATURE_FLAGS`](https://code.claude.com/docs/en/env-vars) | Removes flag-gated features. The documentation says telemetry event logging stays on unless `DISABLE_TELEMETRY` is also set. In our run first-party analytics (`/api/event_logging/v2/batch`) kept running, while Datadog logs, which depend on a feature flag, stopped *(verified by live run `ff-only`)*. |
| [`DO_NOT_TRACK=1`](https://code.claude.com/docs/en/env-vars) | The documentation says it has the same effect as `DISABLE_TELEMETRY` and that `0` leaves telemetry on *(both also verified by live runs `dnt-one` and `dnt-zero`)*. Use either one; we use `DISABLE_TELEMETRY`, which cannot be turned back on by mistake with `0`. |
| `CLAUDE_CODE_GB_DISK_CACHE_WHEN_TELEMETRY_OFF` | Undocumented. It brings back flag-gated features from the last cached flags, but freezes them, including Anthropic's remote kill switches. |
| `CI=1` for Claude Desktop | Undocumented. It stops the app's crash reports, but every program started from the app then behaves as if it were running in CI. |
| Editing `cachedGrowthBookFeatures`, codename flag variables | Forces server-controlled features. Unsupported, and the server can override it. |
| Patching the Claude Code binary or its JavaScript | Modifies signed software. |
| Blocking hosts (hosts file, firewall) | Analytics share `api.anthropic.com` and `claude.ai` with the product itself. Blocking only Datadog leaves the main analytics stream untouched. |
| "Telemetry-free" forks or rebuilds of Claude Code | Redistributed code from a source you cannot verify. |
| Variables that spoof plan, tier or account | Against the terms of use. The server enforces limits anyway. |

## Verify it yourself

Every check sends one short prompt, so it uses a little of your plan.

### Quick check, no extra tools

```powershell
claude -p "Reply OK" --max-turns 1 --debug-file debug.txt
Select-String -Path debug.txt -Pattern 'cc-plugin-telemetry|event_logging|datadoghq'
```

On macOS and Linux, use `grep -E 'cc-plugin-telemetry|event_logging|datadoghq' debug.txt` for the second line.

- **No output:** the telemetry module did not run.
- **With default settings:** you get about 20 lines.

`debug.txt` contains your local paths and session details. Delete it afterwards and don't post it.

### Network-level check

Requirements:
- Node.js 18 or newer.
- OpenSSL. On Windows, run the commands from Git Bash, which ships it.
- The path to your Claude Code executable. In Git Bash on Windows:
  - native install: `"$USERPROFILE/.local/bin/claude.exe"`
  - npm install: `"$APPDATA/npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe"`
  - macOS and Linux: `claude` usually works as is.

```bash
CLAUDE_BIN="$USERPROFILE/.local/bin/claude.exe"   # your path from the list above
node verify/run.mjs default --bin "$CLAUDE_BIN" --isolate --watch
node verify/run.mjs safe    --bin "$CLAUDE_BIN" --isolate --watch --settings config/settings.json
node verify/analyze.mjs default safe
```

`--watch` works on Windows only; leave it out elsewhere.

Expected result:
- `default` ends with `RESULT: telemetry sent` and lists `analytics`, `datadog` and `feature-flags` requests.
- `safe` ends with `RESULT: no telemetry seen` and `connections bypassing the proxy: none`.
- `RESULT: INCONCLUSIVE` means the run cannot prove anything: see [Troubleshooting](#troubleshooting).

To test your real setup instead, with your own `settings.json` and environment:

```bash
node verify/run.mjs mine --bin "$CLAUDE_BIN" --keep-env --watch
node verify/analyze.mjs mine
```

### Proxy-independent check (Windows)

Without the proxy, `--watch` shows which servers Claude Code really connects to. A long prompt gives it time to poll often:

```bash
P="Use your shell tool to wait 70 seconds (Bash: sleep 70, or PowerShell: Start-Sleep -Seconds 70). Then reply DONE."
A="--turns 4 --arg --allowedTools --arg Bash,PowerShell"
node verify/run.mjs direct-default --bin "$CLAUDE_BIN" --isolate --noproxy --watch --prompt "$P" $A
node verify/run.mjs direct-safe    --bin "$CLAUDE_BIN" --isolate --noproxy --watch --prompt "$P" $A --settings config/settings.json
node verify/analyze.mjs direct-default direct-safe
```

Expected result:
- `direct-default` connects to `http-intake.logs.us5.datadoghq.com`.
- `direct-safe` does not.

Analytics go to `api.anthropic.com`, the same address as the model requests, so only the proxy can tell them apart. This check confirms the Datadog result. It also lists every address, and `analyze.mjs` marks the run `INCONCLUSIVE` if DNS does not match an address to a known host.

### What the scripts record

- **What is logged.** [`verify/proxy.mjs`](verify/proxy.mjs) logs method, host, path (query values removed), request size and response status.
  - For telemetry endpoints, it adds event names (only values that look like identifiers) and field names.
  - For model requests, it adds the model, the names of the built-in tools, the number of MCP tools (not their names) and the system prompt length.
  - It never logs headers, tokens, cookies, prompt text, field values or responses.
  - Plain HTTP sent through a `CONNECT` tunnel (for example OpenTelemetry over `http://`) is logged like any other request instead of failing as a TLS handshake.
- **Raw logs.** They are written to `verify/logs` and are ignored by git. They still contain account and server IDs in URL paths, and the debug logs contain local paths. [`verify/analyze.mjs`](verify/analyze.mjs) masks the IDs in its output, so share that output, not the logs.
- **The certificate authority.**
  - Each proxied run creates a new one in a temporary folder and deletes it when the run ends, also after Ctrl+C. Only a crash of the script itself can leave it behind, in your temporary folder.
  - It is valid for 1 day.
  - It is trusted only by Claude Code and the processes Claude Code starts during the run (`NODE_EXTRA_CA_CERTS`).
  - It is never installed in your operating system.

## Troubleshooting

- **`RESULT: INCONCLUSIVE`.** The reasons are printed next to it.
  - Claude Code exited with an error or the model did not answer: check that you are signed in (`claude` works on its own), then run again.
  - A TLS handshake failed: Claude Code refused the proxy's certificate for that host, so its traffic was not inspected.
  - Connections bypassed the proxy: something sent traffic around the proxy. Make sure no other proxy or VPN client redirects Claude Code.
    - `run.mjs` records the proxy port, so `analyze.mjs` counts a connection to any other local port as a bypass too. A local service that Claude Code talks to, such as a local MCP server, an IDE integration or a local OpenTelemetry collector, then shows up here: check the listed address before you treat it as a leak. Logs from older runs without a recorded proxy port keep the previous rule, which accepted any local address.
  - Requests to hosts this script does not know: look at them with `--list`. They may be harmless (a plugin or MCP server you use) or a new telemetry endpoint.
  - The watcher failed or polled too little: run again; use the long prompt for more polls.
- **`openssl ... failed`.** Run from Git Bash, or set `OPENSSL` to the full path of `openssl.exe` (for Git for Windows: `C:\Program Files\Git\usr\bin\openssl.exe`).
- **`could not start "claude"`.** On Windows, `claude` from npm is a script wrapper that Node cannot start directly. Pass the executable with `--bin`, as shown above.

## Methodology

- **Isolation.**
  - Each run starts from an environment with every `CLAUDE*`, `ANTHROPIC*`, `DISABLE_*`, `DO_NOT_TRACK`, `OTEL_*`, `BUN_*`, `ENABLE_*` and `MCP_*` variable removed (unless `--keep-env`).
  - Proxy and TLS variables (`HTTP(S)_PROXY`, `NO_PROXY`, `NODE_OPTIONS`, `NODE_EXTRA_CA_CERTS` and similar) are always removed, so nothing can route around the proxy.
  - Personal settings are excluded with `--setting-sources project`.
  - Only the configuration under test is then added.
- **Positive control.** The same runs with default settings show telemetry through the same proxy, so its absence in the safe runs is meaningful.
- **Validity checks.** A run counts only if Claude Code exits normally, a model request succeeds, every TLS handshake succeeds (so every connection that reached the proxy was inspected), no unknown host is contacted, and the log is complete. With `--watch`, the watcher must also have run, polled at least 10 times and seen no connection that bypassed the proxy. Otherwise the verdict is `INCONCLUSIVE`.
- **Completeness control.** We read the Windows TCP table of the whole Claude Code process tree.
  - Through the proxy, no connection other than the proxy itself appeared.
  - Without the proxy, the Datadog address appeared in the default run only.
- **Time control.** 75-second sessions catch reports that are sent on a timer.
- **Two engines.** We tested the npm CLI and the engine bundled with Claude Desktop. The bundled engine ran with the variables the app sets for personal accounts: `CLAUDE_CODE_ENTRYPOINT=claude-desktop` and `BUN_ENABLE_CRASH_REPORTING=0`.
- **Three ways of applying the settings,** each tested alone:
  - a `--settings` file;
  - environment variables;
  - the user `settings.json` (`--setting-sources user`).
- **Packaging in 2.1.347** *(static analysis)*: the npm package `@anthropic-ai/claude-code@2.1.347` no longer ships a JavaScript `cli.js` bundle. It installs a native compiled Bun AOT executable (`bin/claude.exe`, ~315 MB) with no extractable JavaScript or bytecode (`contents=0`, `bytecode=0`) and with `--no-crash-report-upload` compiled into the binary (suppressing `bun.report`). Public analyses and patching tools designed around `cli.js` or unpacked `.bun` JS bundles are therefore outdated for 2.1.347.
- **Desktop app statements** come from reading the app's shipped JavaScript (`app.asar`, version 19.9903.1), not from a network capture.

## Revert

1. Remove the variables from the `env` object in `settings.json`.
2. Delete the user environment variables:

```powershell
foreach ($name in 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY', 'CLAUDE_CODE_USE_POWERSHELL_TOOL') {
  [Environment]::SetEnvironmentVariable($name, $null, 'User')
}
```

Setting a variable to `0` or `false` does **not** turn telemetry back on. The [documentation](https://code.claude.com/docs/en/env-vars) says that any non-empty value of `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, including `0`, keeps the behavior on *(also verified by live run `dt-zero` for `DISABLE_TELEMETRY=0`)*; static analysis shows the same for `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` *(static analysis only)*. By contrast, the documentation says `DO_NOT_TRACK=0` leaves telemetry on *(also verified by live run `dnt-zero`)*, and static analysis shows that `DISABLE_AUTOUPDATER` also activates only on `1`, `true`, `yes` or `on` *(static analysis only)*. Remove the variables instead of setting them to `0`.

## Contributing results

Results from macOS, Linux and newer Claude Code versions are welcome. Open an issue with:
- your operating system and `claude --version`;
- the output of `node verify/analyze.mjs <labels> --list`, which masks account and server IDs.

Never attach the raw files from `verify/logs`.

## Related work

- [B1anYu/claude-telemetry-audit](https://github.com/B1anYu/claude-telemetry-audit): an in-depth analysis of Claude Desktop and CLI telemetry (in Chinese), including the desktop policy keys.
- [wtfwhs/tengu-decoded](https://github.com/wtfwhs/tengu-decoded): Claude Code internals (feature flags and telemetry), with an opt-out matrix derived from the code.
- [Pyroxin/opinionated-claude-skills](https://github.com/Pyroxin/opinionated-claude-skills): includes `extras/harden-claude-config.sh`, a settings hardening script built on documented switches.

Note that Claude Code 2.1.347 ships as a native Bun AOT binary (`bin/claude.exe`) with no `cli.js` and no extractable JS bundle *(static analysis)*, so earlier public analyses and tools built around `cli.js` or unpacked JS modules are outdated for current builds.

What this repository adds:
- before/after measurements of current Claude Code on Windows, at the network level;
- a check that does not depend on the proxy;
- the scripts to repeat both, with a verdict that says when a run proves nothing.

## References

- Claude Code: [Data usage](https://code.claude.com/docs/en/data-usage)
- Claude Code: [Environment variables](https://code.claude.com/docs/en/env-vars), including [features that need feature-flag fetching](https://code.claude.com/docs/en/env-vars#features-that-need-feature-flag-fetching)
- Claude Code: [Settings reference](https://code.claude.com/docs/en/settings-reference)
- Claude Code: [Settings](https://code.claude.com/docs/en/settings)
- Claude Desktop: [Telemetry and egress](https://claude.com/docs/third-party/claude-desktop/telemetry) (third-party deployments)
- Privacy Center: [Model improvement settings](https://privacy.claude.com/en/articles/12109829-what-are-the-model-improvement-privacy-settings)

## License

[MIT](LICENSE). "Claude" and "Claude Code" are trademarks of Anthropic, PBC. They are used here only to describe the software that was tested.

*Independent community research.*
