# VPS Manager: panel audit and design report

**Audit date:** 2026-12-06

**Branch:** `redesign/full-panel-audit`

**Baseline:** `4fcdb8e7716cf61be0e7e100e405b60fa4e24143`
**Delivery state:** implementation, integrated local checks, fixture browser review and final independent code review are complete. This branch is ready for code review; real-host staging checks below remain outstanding. No production deployment was performed.

The redesign gives the panel a coherent graphite, mint and IBM Plex visual system while retaining its eight page surfaces and operational workflows. The audit also addressed failures that could lose edits, present stale data, duplicate mutations, overwrite files, rewrite repository history, or misreport recovery. The result is supported by source review, isolated browser exercises and focused regression tests. It is a bounded engineering audit, not an exhaustive security certification.

## Scope and evidence

The reviewed surfaces are Login, Dashboard, Files including its editor and preview, Terminal, Processes, PM2 apps, Git sync including setup and all five tabs, and Settings including updates. Existing navigation order and major feature groups remain recognizable. Shared dialogs, alerts, forms and responsive navigation now follow the same interaction rules.

Browser work used the loopback fixture at `http://127.0.0.1:4173`. Its [preview server](../../scripts/audit-preview.mjs) serves built frontend assets and implements synthetic API and socket state through the [in-memory fixture](../../tests/fixtures/audit-state.mjs). It does not import the production server. Screenshots show a visible **FIXTURE PREVIEW** badge, synthetic server names and sample data. Desktop captures are 1440 × 960; phone captures are 390 × 844. They demonstrate UI appearance and fixture behavior, not successful operations on a real server.

Backend verification used injected command/socket adapters and temporary local filesystem and Git repositories. No production backend was started for this review. No real host PTY, PM2 app, systemd unit, SSH connection, process signal, Git sync daemon or updater was run. Tests that use GNU coreutils for temporary-file metadata operate on disposable local files only.

The report links directly to implementation and regression evidence. The [validation checkpoint](#validation-checkpoint) records completed checks separately from pending integration work; the [real-host deployment checks](#real-host-deployment-checks) cover behavior the fixture cannot establish.

## Design direction

The panel is a working environment for repeated inspection and maintenance. Dense information benefits from stable alignment, quiet containers and a clear distinction between navigation, ordinary actions and destructive actions. The redesign uses one dark palette throughout the shell, charts, tables, terminal and editor. Mint indicates selection, focus and useful state; the main action uses off-white. Warning and danger colors appear with explanatory text.

The implemented values live in the [Tailwind tokens](../../tailwind.config.js) and [shared styles](../../src/index.css). The [editor theme](../../src/lib/editorTheme.ts) and [terminal theme](../../src/lib/termTheme.ts) extend the same palette into their embedded workspaces.

| Element | Implemented direction | Purpose |
| --- | --- | --- |
| Canvas and surfaces | `#101113` canvas, `#17191b` surface, `#212427` raised controls | Establish depth without decorative gradients or glass effects. |
| Text and borders | `#edf0f2` main text, `#a6adb5` secondary text, `#8b949e` quieter labels, `#2a2d31` borders | Give headings, values and supporting information consistent roles. |
| Accent and state | Mint `#5ee0b5`; amber warnings and red errors | Reserve color for information, focus and selection. State also has a written label. |
| Typography | IBM Plex Sans for interface text; IBM Plex Mono for paths, code, identifiers and numeric detail | Keep prose readable and operational values easy to compare. System fonts provide fallbacks. |
| Scale | 12–14px labels/body, 16px section titles, 28px page titles, 32px principal metrics | Create hierarchy without oversized dashboard decoration. |
| Geometry | 4px spacing rhythm; 8px controls, 12px cards and 16px dialogs | Make unrelated pages feel like one application. |
| Controls | 16px icons with 1.5px strokes; sentence-case labels; quiet secondary and explicit destructive actions | Reduce competing emphasis and make action intent predictable. |
| Phone behavior | Wrapped toolbars, responsive rows, drawer navigation and larger touch controls | Keep operational actions usable within a 390px viewport. Primary buttons and icon targets reach 44px where defined; smaller secondary controls use the shared responsive rules. |
| Motion and focus | Visible mint focus outlines, reduced-motion rules, short transitions, no glowing status pulse | Preserve keyboard orientation without persistent visual noise. |

The [application layout](../../src/components/Layout.tsx) keeps Workspace, Operations and Panel navigation groups, active-route indication, collapse behavior and the original product credit. Shared [Modal](../../src/components/Modal.tsx), [workspace dialog behavior](../../src/lib/workspaceDialog.ts) and [navigation guards](../../src/lib/navigation.ts) provide focus trapping, Escape handling, focus restoration and unsaved-work warnings where applicable. Those mechanisms improve keyboard behavior; this audit does not claim complete assistive-technology or WCAG conformance testing.

![Dashboard showing the graphite surfaces, mint resource history and aligned numeric detail](screenshots/dashboard-desktop.png)

## Surface findings and implemented fixes

| Surface | Finding or failure addressed | Resulting behavior and retained features | Code and visual evidence |
| --- | --- | --- | --- |
| Login | Form states, password visibility and session messaging needed to match the rest of the panel. | A labeled password field, accessible visibility toggle, pending submit state and announced failure message support the same single-user sign-in flow. Host and version remain visible. Session-duration copy explains the browser session. | [Login](../../src/pages/Login.tsx); [desktop capture](screenshots/login-desktop.png). |
| Dashboard | A disconnected or delayed stream could look current; missing data and collection time needed explicit meaning. | Resource metrics, two-minute CPU/memory history, network rates, system detail and quick actions remain. Rates use elapsed sample time; reconnect resets the prior sample. Waiting, live and interrupted states are distinct, system-read failures offer retry, and actions have immediate duplicate protection plus consequence-aware confirmation and output. | [Dashboard](../../src/pages/Dashboard.tsx); [desktop](screenshots/dashboard-desktop.png), [phone](screenshots/dashboard-mobile.png). |
| Files | Late directory responses could replace the current folder; failed navigation needed to retry the requested path. Destructive and transfer actions needed consistent focus and error handling. | Folder navigation, breadcrumbs, search, sorting, selection, create, rename, delete, copy/move, upload and download remain. Request sequencing rejects stale listings, selection anchors are stable, and collision/transfer errors remain visible. Phone controls and rows fit the shared visual system. | [File manager](../../src/pages/FileManager.tsx), [file row](../../src/components/files/FileRow.tsx); [desktop](screenshots/files-desktop.png), [phone](screenshots/files-mobile.png). |
| Files: editor | Concurrent manual/autosaves could finish out of order; route changes could discard drafts; external writers could be overwritten. | Syntax editing, search, undo/redo, indentation, editor preferences, optional autosave and the phone key bar remain. A serialized/coalescing save queue preserves the latest snapshot. Client navigation, Back and unload are guarded. Revision conflicts preserve the draft, stop queued saves and require an explicit reload decision. | [File editor](../../src/components/FileEditor.tsx), [save queue](../../src/lib/editorSaveQueue.ts), [CodeMirror wrapper](../../src/components/CodeEditor.tsx); [desktop](screenshots/editor-desktop.png), [phone](screenshots/editor-mobile.png). |
| Files: preview | Preview fetches needed cancellation and a body-size limit; unsupported media needed a useful fallback. | Images retain zoom, rotation and fit; audio, video and PDF use browser viewers. Authenticated blob requests enforce a 32MiB ceiling, abort on close or selection change and revoke object URLs. Unsupported, oversized or failed media offers download and retry where appropriate. | [Preview](../../src/components/FilePreview.tsx), [API/transfer helpers](../../src/lib/api.ts). Final media-browser exercise is tracked below. |
| Terminal | Token rotation, asynchronous clipboard completion and split-pane focus could disrupt or misdirect input. Closing a live workspace needed an explicit consequence. | Tabs, split panes, search, font controls, saved commands, clipboard and phone modifiers/key bar remain. Focus selects the input owner, stale clipboard work cannot target another shell, Unicode paste is chunked within socket limits, and same-family token rotation renews socket authorization in place. Navigation warns before closing active shells. | [Terminal page](../../src/pages/Terminal.tsx), [pane](../../src/components/TerminalPane.tsx), [key bar](../../src/components/TerminalKeyBar.tsx); [desktop](screenshots/terminal-desktop.png), [saved commands](screenshots/terminal-commands-desktop.png), [split panes](screenshots/terminal-split-desktop.png), [phone](screenshots/terminal-mobile.png). |
| Processes | Loading, failure, no results and stale data were insufficiently distinct; stop actions needed keyboard and duplicate-action protection. | Search, keyboard-operable sorting, optional five-second refresh, CPU/memory metrics and TERM/KILL controls remain. Request generations reject stale reads. Errors have retry, sort headers expose their state, and stop confirmation starts on Cancel with pending/error feedback and an immediate mutation lock. | [Processes](../../src/pages/Processes.tsx); [desktop](screenshots/processes-desktop.png), [phone](screenshots/processes-mobile.png). |
| PM2 apps | Boot settings could spin indefinitely after failure, logs did not reliably resubscribe after reconnect, and successful start/configuration changes could overstate boot persistence. | Summary, list, app detail, four-stage creation, lifecycle actions, scaling, environment, smart restart, logs and boot tools remain. Reads have loading/error/retry states; log messages are shape-checked and reconnect resubscribes. Immediate locks block duplicate lifecycle/save actions. Boot state can be unknown; starting an app and saving it for boot have separate outcomes. | [PM2 page](../../src/pages/PM2Manager.tsx), [boot panel](../../src/components/pm2/BootPanel.tsx), [app detail](../../src/components/pm2/AppDetailSheet.tsx), [new app](../../src/components/pm2/NewAppWizard.tsx), [logs](../../src/components/pm2/LogPanel.tsx), [boot summaries](../../src/lib/pm2.ts); [desktop](screenshots/pm2-desktop.png), [phone](screenshots/pm2-mobile.png). |
| Git sync | Repository races could mix details and branches; unsaved sync settings could disappear; failed commit/push stages could be misleading. | Repository selection, GitHub settings/setup and all five tabs remain in their original order. Requests capture the repository path and reject obsolete results. Resource failures have retry, mutations lock immediately, commit stages stop after failure and push failure preserves a truthful local-commit message. Repository switch, route navigation and unload protect unsaved sync settings. | [Git sync](../../src/pages/GitSync.tsx), [shared types/API](../../src/components/git-sync/model.ts), [setup](../../src/components/git-sync/SetupWizard.tsx); [desktop](screenshots/git-desktop.png), [phone overview](screenshots/git-mobile.png), [phone repository](screenshots/git-repository-mobile.png). |
| Settings and updates | Unknown/offline checks could appear successful, simultaneous actions could race, and update progress could treat idle as complete or leave timers behind. | Update checks, channels, frequency, reminders, scheduled installs, release details and update progress remain. Preferences load independently, operations are exclusive, time windows save atomically and manual install requires confirmation. Failure history retains logs/rollback detail; idle and unreachable stay pending; completion and reload timers clean up on unmount. | [Settings](../../src/pages/Settings.tsx), [update API](../../src/lib/update.ts), [progress](../../src/components/UpdateProgress.tsx), [prompt](../../src/components/UpdateModal.tsx); [desktop](screenshots/settings-desktop.png), [phone](screenshots/settings-mobile.png), [confirmation](screenshots/update-confirm-desktop.png). |

The eight top-level surfaces are represented above; the editor and preview are listed separately because their data-loss and resource-management concerns merit explicit evidence.

![Files workspace with the shared navigation, toolbar and table treatment](screenshots/files-desktop.png)

### Git setup and five-tab coverage

| Area | Behavior retained or corrected | Evidence |
| --- | --- | --- |
| Setup and GitHub settings | Identity, existing/generated SSH key, account versus deploy-key instructions, explicit connection test, clone and panel disconnect remain. A status GET performs no SSH test. `checked:false` is “Connection not checked”; explicit `disconnected:true` is “Disconnected from this panel.” Key replacement invalidates earlier verification and warns that the shared key can affect other services. Panel disconnect preserves shared keys and global identity. | [Setup wizard](../../src/components/git-sync/SetupWizard.tsx), [settings orchestration](../../src/pages/GitSync.tsx), [backend recovery tests](../../tests/server-recovery.test.cjs). |
| Changes | Stage/unstage, diff, discard, commit, pull, push, stash and unstash remain. Unstash is available even with a clean worktree. Commit and push outcomes distinguish a failed push from a failed local commit. File operations use literal pathspecs server-side. | [Git page](../../src/pages/GitSync.tsx), [worktree adapter](../../server/git-worktree.cjs), [Git worktree tests](../../tests/server-git-worktree.test.cjs), [Changes capture](screenshots/git-desktop.png). |
| History | Commit history remains repository-scoped; loading and failures do not silently reuse another repository’s results. | [Repository loading](../../src/pages/GitSync.tsx). |
| Branches | List, create, checkout and delete remain. Structured branch objects come from the branches endpoint rather than the info endpoint’s string list. Delete confirmation explains the unmerged-commit consequence. | [Git page](../../src/pages/GitSync.tsx), [operation regressions](../../tests/server-operations.test.cjs). |
| Tags | List, create and delete remain, with local-only deletion wording. New branch/tag and diff workflows use the shared dialog. | [Git page](../../src/pages/GitSync.tsx). |
| Auto-sync | Enablement, interval, pull/push choices, commit template, PM2 association and daemon status/logs remain. Unsaved form edits survive ordinary action refreshes. The retry option accurately describes a fast-forward pull followed by another push; divergence/conflicts pause for manual review. | [Git page](../../src/pages/GitSync.tsx), [daemon](../../server/git-sync.cjs), [sync tests](../../tests/server-git-sync.test.cjs), [Auto-sync capture](screenshots/git-autosync-desktop.png). |

Tabs have tab/tabpanel relationships and keyboard navigation. Sidebar repository selection and quick-sync actions are separate accessible controls, avoiding nested interactive targets. Parent browser review confirmed that rapid repository switching ends on the correct `harbor-worker` / `develop` data and that canceling a repository switch retains the edited sync interval.

![Auto-sync form with fast-forward retry wording and separate repository actions](screenshots/git-autosync-desktop.png)

## Backend and data-integrity findings

These changes support the UI’s promises. Command-adapter and temporary-resource tests establish specific behaviors; they do not establish compatibility with every host filesystem, service manager or PM2 version.

| Finding | Implemented correction | Evidence and limits |
| --- | --- | --- |
| Lexical path checks alone allow prefix and symlink escapes. | Allowed roots and existing path ancestors are canonicalized, absolute paths are required and traversal, malformed values, dangling-link escapes and prefix siblings are rejected. The returned lexical path preserves rename/delete semantics for the link itself. | [Filesystem validator](../../server/filesystem.cjs), [filesystem tests](../../tests/server-filesystem.test.cjs). A hostile local writer can still race a check and later mutation; see residual risks. |
| Copy/move could merge or overwrite an existing destination, and cross-device moves needed a recoverable failure path. | Existing destinations return HTTP 409. Native copy preserves names and symlinks without force. Moves reserve destinations/exclusively link files, handle `EXDEV` by copying and remove the source only after success. Failed cross-device copies retain the source and may leave visible partial destinations for recovery. | [Copy/move helpers](../../server/filesystem.cjs), [collision and EXDEV tests](../../tests/server-filesystem.test.cjs). Cross-device directory moves are not an atomic transaction. |
| An editor save could overwrite an external writer or partially replace a file. | Reads return a SHA-256 revision. The optional `expectedRevision` is checked before and during preparation; mismatches return HTTP 409 `FILE_CHANGED`. Saves serialize by canonical target, write a private sibling temporary file and replace atomically. The editor forwards the latest successful revision and preserves a conflicted draft. Legacy callers without a revision retain compatibility. | [Revision store](../../server/file-revisions.cjs), [editor integration](../../src/components/FileEditor.tsx), [revision tests](../../tests/server-file-revisions.test.cjs), [workspace tests](../../tests/workspace.test.mjs). All 151 integrated tests pass, including the bounded-read growth regression and Linux ACL/xattr preservation and failure cases. |
| Atomic replacement can lose Unix metadata or detach hard-link aliases. | Existing-file saves use GNU coreutils `cp --attributes-only --preserve=mode,ownership,xattr` before replacement so permissions, owner, ACLs and xattrs are preserved or the save fails with HTTP 409 `FILE_METADATA_UNAVAILABLE`. Multi-link files fail explicitly with HTTP 409 `HARD_LINKED_FILE`. An ordinary final symlink is retained while its resolved target is saved. | [Metadata-preserving save](../../server/file-revisions.cjs), [revision tests](../../tests/server-file-revisions.test.cjs), [ACL/xattr regressions](../../tests/server-file-metadata.test.cjs). Verify GNU coreutils and actual filesystem metadata support on the deployment host. |
| Shell interpolation, option-like input, Git pathspec magic and line-parsed filenames can change operation meaning. | Git/identity/key/clone and PM2 operations use executable/argv calls with validation. Literal file actions use `--literal-pathspecs` and an option terminator. Git status is parsed from NUL-delimited porcelain output, including rename records. Spaces, Unicode and special characters remain data. Clone destinations are confined and collisions return 409. | [API routes](../../server/index.cjs), [literal pathspec/status parser](../../server/git-worktree.cjs), [real temporary Git tests](../../tests/server-git-worktree.test.cjs), [operation tests](../../tests/server-operations.test.cjs). |
| Automatic conflict resolution could rewrite or discard repository history. | Auto-sync integrates with fast-forward-only behavior. Divergence and unresolved conflicts pause sync; no forced push, reset, prefer-local resolution or rebase is used by the daemon. A rejected push retains the local commit and pending commits can be retried without new worktree edits. | [Sync implementation](../../server/git-sync.cjs), [sync regressions](../../tests/server-git-sync.test.cjs). Conflicts still require operator review. |
| Read-only status requests could start background work; unsafe runtime/PID files could target unrelated processes. | Sync and GitHub GET status do not start a daemon or SSH connection. Daemon runtime uses an owner-checked private 0700 directory and 0600 files, guarded no-follow opens, bounded/redacted logs, an exclusive singleton reservation and validated PID/UID/start-time/script identity before signaling. | [Daemon runtime](../../server/git-sync-runtime.cjs), [read-only status](../../server/git-sync-status.cjs), [runtime recovery tests](../../tests/server-recovery.test.cjs), [status regressions](../../tests/server-git-sync.test.cjs). Linux `/proc` identity behavior needs real-host validation. |
| Disconnecting the panel could remove shared SSH keys/global identity; failed regeneration could lose the old key. | Disconnect now writes a persistent panel-only marker and clears its connection state while preserving shared SSH keys, global Git identity, repositories and files. Explicit setup/generate/test clears the marker. Key generation stages a complete pair before installation, backs up the original and attempts rollback if installation fails; incomplete restoration retains private recovery material with an explicit error. | [Routes](../../server/index.cjs), [staged key helper](../../server/ssh-keys.cjs), [key/disconnect recovery tests](../../tests/server-recovery.test.cjs), [setup copy](../../src/components/git-sync/SetupWizard.tsx). Two-file installation is recoverable, not a filesystem-wide atomic transaction. |
| PM2 configuration changes could drop app settings, fail without recovery or imply boot persistence after only starting the app. | Smart-restart reconstructs the app configuration while preserving user settings, uses private original/replacement files and attempts to restore the original on replacement failure. Failed restoration retains recovery configuration. Advanced start accepts `saveForBoot`; successful start plus failed save returns `savedForBoot:false` and `saveError`, which the UI presents as partial success. | [PM2 recovery](../../server/pm2-recovery.cjs), [PM2 routes](../../server/pm2.cjs), [creation UI](../../src/components/pm2/NewAppWizard.tsx), [recovery tests](../../tests/server-recovery.test.cjs), [operation tests](../../tests/server-operations.test.cjs). Actual reboot restoration remains untested. |
| Transient refresh failure, cross-tab races and live-token rotation could end work or revive an old session. | Authentication distinguishes definitive 401/403 renewal failure from transient network/server failure, bounds retries/timeouts, respects Retry-After and shares concurrent renewal. Generations reject stale refresh results after logout/new login/cross-tab changes. API retries are bounded; uploads replay only a marked pre-body auth rejection. Connected sockets accept rotation only within their original session family, extending authorization without destroying live PTYs/logs. | [Auth](../../src/lib/auth.ts), [API/transfer helpers](../../src/lib/api.ts), [socket client](../../src/lib/socket.ts), [session store](../../server/sessions.cjs), [socket server](../../server/sockets.cjs), [50 auth regressions](../../tests/auth.test.mjs), [server session/socket tests](../../tests/server-security.test.cjs), [operation tests](../../tests/server-operations.test.cjs). |
| Duplicate update launches, unchecked idle results and unmanaged timers could create conflicting work or false success. | Updater launch has an exclusive reservation with descriptor cleanup on failure. Disabling checks clears relevant scheduled timers. Settings serialize checks/saves/launches, validate whole time-window drafts and retain failure/rollback logs. Progress polls sequentially, times out unreachable requests and clears poll/reload timers on unmount. | [Updater](../../server/updater.cjs), [Settings](../../src/pages/Settings.tsx), [progress](../../src/components/UpdateProgress.tsx), [14 Settings tests](../../tests/settings.test.mjs), [updater regressions](../../tests/server-security.test.cjs). No installation or restart was performed. |
| Known dependency advisories were present in the dependency graph. | Dependency upgrades and overrides bring the audit result to **0 reported vulnerabilities** at the recorded checkpoint. | [Manifest](../../package.json), [lockfile](../../package-lock.json), [dependency regression](../../tests/dependencies.test.cjs). This is the current advisory result, not proof that dependencies are vulnerability-free. |

Socket handlers also validate event shapes, terminal dimensions/ownership and input size, contain PTY/spawn errors, isolate PM2 log stream ownership by socket and disconnect revoked/expired sessions. Upload authentication is checked before body processing. Proxy trust remains an explicit deployment configuration. These are covered by the [server operation regressions](../../tests/server-operations.test.cjs).

## Screenshot index

All captures in this report are actual fixture-preview images. They record different moments of the audit and may predate final wording or minor responsive refinements. They are not a pixel-perfect assertion of the final source. The phone terminal capture was refreshed after fixture socket output was ready and inspected at 390 × 844; its commands are simulated.

| Surface or state | Desktop | Phone |
| --- | --- | --- |
| Login | [Sign in](screenshots/login-desktop.png) | [Sign in](screenshots/login-mobile.png) |
| Dashboard | [Overview](screenshots/dashboard-desktop.png) | [Overview](screenshots/dashboard-mobile.png) |
| Files | [File table](screenshots/files-desktop.png) | [File table](screenshots/files-mobile.png) |
| Editor | [Editor](screenshots/editor-desktop.png), [revision conflict](screenshots/editor-conflict-desktop.png), [reloaded disk version](screenshots/editor-reloaded-desktop.png) | [Editor with key bar](screenshots/editor-mobile.png) |
| Terminal | [Terminal](screenshots/terminal-desktop.png), [saved commands](screenshots/terminal-commands-desktop.png), [split panes](screenshots/terminal-split-desktop.png) | [Terminal](screenshots/terminal-mobile.png) |
| Processes | [Process table](screenshots/processes-desktop.png) | [Process list](screenshots/processes-mobile.png) |
| PM2 | [Apps](screenshots/pm2-desktop.png) | [Apps](screenshots/pm2-mobile.png) |
| Git sync | [Changes](screenshots/git-desktop.png), [Auto-sync](screenshots/git-autosync-desktop.png), [unchecked connection](screenshots/git-setup-desktop.png), [reconnected](screenshots/git-reconnected-desktop.png) | [Overview](screenshots/git-mobile.png), [selected repository](screenshots/git-repository-mobile.png) |
| Settings | [Preferences](screenshots/settings-desktop.png), [update confirmation](screenshots/update-confirm-desktop.png) | [Preferences](screenshots/settings-mobile.png) |

![Phone editor with the shared palette and dedicated code key bar](screenshots/editor-mobile.png)

## Validation checkpoint

**Final local checkpoint: 151/151 tests passed, zero failures and zero skips. TypeScript, production build, dependency audit, whitespace check and native node-pty import passed. The final added bounded-growth regression was followed by another complete passing test suite.**

| Check | Recorded result | What it establishes |
| --- | --- | --- |
| `npm run typecheck` | Pass, exit 0 | Current TypeScript integration at the recorded checkpoint. |
| `npm test` | 151/151 pass, zero skips, exit 0 | Auth, workspace, Settings, backend, real temporary Git, Linux ACL/xattr and fixture regressions, including bounded reads when files grow after stat. |
| `npm audit` | 0 vulnerabilities, exit 0 | No advisories reported for the recorded dependency graph. |
| `npm run build` | Pass, exit 0 | Production frontend assets compile. This does not deploy or exercise the production backend. |
| `git diff --check` | Pass, exit 0 | No whitespace errors in the reviewed diff. |

The standard local commands are defined in the [package scripts](../../package.json). They can be rerun without starting production operations:

```bash
npm run typecheck
npm test
npm audit
npm run build
git diff --check
```

For a separate isolated browser session, the existing fixture entry point is:

```bash
npm run build
npm run preview:audit -- --port 4173
```

That preview binds to loopback, exposes synthetic normal/error/empty/offline/update modes and displays its fixture badge. It is an audit tool, not the production server.

### Browser behavior already verified by the lead

- Desktop and phone layout review covered Dashboard, Processes, PM2, Git, Settings, Files/editor and Terminal; Login and update confirmation have captured states.
- Editor client-link and SPA Back navigation prompt before leaving. Cancel retains the draft; explicit leave proceeds.
- Canceling terminal navigation retains the live fixture shell. Split-pane focus selects the input target without dropping the other pane.
- The phone navigation drawer traps focus, closes on Escape, restores focus and provides 44px navigation targets.
- The destructive process dialog starts on a safe action, traps focus and cancels without issuing the fixture mutation.
- Rapid Git repository switching settles on the correct `harbor-worker` / `develop` branch set. Canceling a repository change preserves the unsaved interval value `45`.
- The 390px viewport accommodates the refined PM2 subtitle and Processes search control without the previously observed width pressure.

### Final browser and review outcomes

- External-write conflict returned `409 FILE_CHANGED`; the editable draft remained visible and Save stayed blocked. Canceling reload retained the draft. Confirmed reload adopted the disk version, and a subsequent edit/save was verified independently through the fixture API.
- With fixture errors enabled, confirmed reload failed visibly and preserved both the draft and conflict block. Restoring normal mode and retrying adopted the disk version.
- Canceling navigation away from dirty Git settings retained interval `45`; saving persisted `intervalSeconds: 45`, verified through the authenticated API.
- GitHub panel disconnect displayed the preserved-key/identity notice. Explicit connection testing reconnected the panel. API reads confirmed the same SSH public key, Git identity, repository inventory and sync configuration across reconnect; disconnect did not delete repositories or settings.
- Phone terminal output was captured after connection and a simulated command. The page had no global horizontal overflow at 390px. Mobile drawer logout confirmation, Escape ownership and explicit shell-closing logout were exercised.
- A final independent read-only review covered the backend entrypoint, revision helper, literal Git worktree handling, SSH key recovery, PM2 recovery, runtime process identity and navigation integration; it reported no additional blocking findings.

Media rendering is subject to browser codec/PDF support. The fixture and source review do not certify every native media format or actual host integration; those boundaries remain explicit below.

## Residual risks and compatibility limits

- **Local hostile filesystem races remain.** Canonical validation and revision checks reduce ordinary mistakes and external-edit conflicts, but a process able to replace path components can still race a check and rename/write. The editor’s final revision-check-to-rename interval is not a compare-and-swap filesystem primitive. These changes do not make a privileged panel safe against a hostile local account with write access to the same directories.
- **Revision enforcement is optional for compatibility.** Updated editor requests send `expectedRevision`; an older or other API client that omits it does not receive optimistic concurrency protection. SHA-256 compares content, so a change that restores identical bytes is indistinguishable from unchanged content.
- **Metadata preservation has a host dependency.** Existing-file atomic saves depend on GNU coreutils metadata-copy behavior and filesystem support for owner/mode/ACL/xattr preservation. Unsupported preservation fails with 409 rather than silently changing attributes. Hard-linked files require another editing method. Verify these cases on the actual deployment filesystem.
- **Recovery is explicit but not universal.** Cross-device directory moves and two-file key installation can leave partial state when I/O or rollback also fails. PM2 recovery can fail too. Those paths retain sources/backups or recovery locations where possible and report failure; they are not transactional guarantees across every failure mode.
- **Shared identity and privileges still matter.** Panel disconnect does not revoke a key from GitHub or stop other clients from using it. Generating a replacement affects the shared key. The panel’s server process retains the privileges needed for its administration features; the selected allowed roots and deployment user need real-host review.
- **Fixture coverage has a boundary.** Synthetic success cannot establish PTY behavior, systemd integration, PM2 compatibility, host SSH policy, actual updater rollback or reboot restoration. Browser-native PDF/audio/video support also varies. No broad penetration test or full assistive-technology certification was performed.
- **Dependency audit is time-bound.** Zero reported advisories describes the checked graph and registry data on the audit date. Future advisories and uncatalogued flaws remain possible.

## Real-host deployment checks

These checks remain outstanding and should run in a disposable staging VPS with a recovery path before production rollout. They address specific untested integration boundaries in this branch.

- [ ] **Deployment identity and paths:** confirm the service user, allowed filesystem roots, reverse-proxy trust setting and refresh-cookie behavior match the intended host. Test an allowed symlink and a rejected escape without using production content.
- [ ] **Filesystem and editor:** on the host filesystem, test an ordinary revision conflict, preserved mode/owner/ACL/xattrs, a metadata-copy failure and hard-link refusal. Exercise an actual cross-device move with a deliberate collision and interrupted copy; verify source and partial-destination recovery.
- [ ] **Authentication and sockets:** keep a disposable shell/log stream open through token renewal, a temporary network outage, tab focus restoration, logout and family revocation. Verify a different session family cannot renew an existing socket.
- [ ] **Terminal:** validate PTY sizing, Unicode/bracketed paste, split focus, reconnect/expiry behavior and process cleanup using disposable commands under the deployment user.
- [ ] **PM2:** use a disposable app with representative args, environment, cluster settings and watch configuration. Verify smart-restart success, forced replacement failure and rollback. Separately verify process-list save failure and daemon-at-boot configuration; only a staging reboot establishes restoration.
- [ ] **Git and runtime:** use throwaway local/remotes to verify fast-forward, rejected push, divergence pause and manual recovery. Confirm the runtime directory is private 0700 under the correct owner, singleton enforcement works and stale/PID-reuse state does not signal an unrelated process.
- [ ] **SSH lifecycle:** inventory consumers of the shared key. In staging, verify panel disconnect leaves keys/global Git identity intact, explicit reconnect tests as expected and staged replacement recovers from installation failure. Confirm key/known-host policy before a real connection test; explicit testing may accept a new host key.
- [ ] **Updater:** test one launch under concurrent requests, release-channel selection, scheduled-window timezone behavior, restart visibility, an induced install/startup failure and restoration of the previous version. Confirm failure logs and private recovery artifacts are readable only by the intended operator.
- [ ] **Staging release gate:** smoke-test the built application and backend in the disposable staging deployment after the applicable checks above. Local validation and independent diff review are complete; production deployment remains a separate action.

## Attribution

The design audit adapts methodology from **unslop**, by [Damir Sokolovsky](https://x.com/heydamir), under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). The adaptation applies its consistency and visual-noise review to this application’s tokens, layouts, copy and interaction states. See the [attribution record](ATTRIBUTION.md) for the scope of that credit.

The original product credit **“Made by SiAM”** remains in the application’s [footer](../../src/components/Footer.tsx). Methodology attribution does not transfer product authorship or change the application’s license.
