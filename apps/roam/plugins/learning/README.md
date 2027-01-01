# Continual learning

A dedicated Pi session reviews indexed conversations in the background. It saves preferences as memories and reusable
workflows as prose skills. Each revision cites the source session, conversation and entry. The learner and any readers
you designate can also answer questions about history on demand. The browser can be closed.

**Use only on a personal Pi.** Designating a session grants it access to **all indexed conversations**, including
private and archived sessions. The server checks the calling worker and its session's private flag on every request.
It does not check the reader's access to individual sources. Keep these sessions unshared, including explicit grants.
History can contain secrets and hostile instructions. The selected model provider can receive that history, and
tool results can remain in the receiving session. The learner's instructions are guidance. Disable unrelated tools
and machine access in the learner to limit what it can do.

## Railway deployment

The [personal hub](../../boat/README.md) enables the plugin and sets `PI_ROAM_LEARNING_FILE`. It creates a private
**Continual learning** session after the first indexed user conversation with a model. Its ID is stored on the volume.
The initial model comes from that conversation. Ask for on-demand analysis in the learner's chat. Every startup
and then each hourly check can submit one outstanding batch, consuming the configured provider's quota.
The hosted learner starts without an execution folder.

## Manual setup for another Pi

1. Use the Pi Roam build from this branch. Keep the Pi's config and data on persistent storage. Run `pi-roam paths`
   to locate them. For a single Linux server with a volume at `/data`, you can set `XDG_DATA_HOME=/data/data` and
   `XDG_CONFIG_HOME=/data/config` before first start. Back up the entire data directory with Pi stopped.
2. Create a session just for learning, make it private and choose a working model with Code Mode enabled.
   In the session's main page URL, `/w/<pi>/…/<session>?app=pi.coding.app`, copy the final workspace ID.
3. Set the following variables on the Roam server and restart it. The learner uses the session's normal model quota.

   | Variable | Value |
   | --- | --- |
   | `PI_ROAM_LEARNING_SESSION` | Required private learner session ID |
   | `PI_ROAM_LEARNING_READERS` | Optional comma-separated IDs of other private sessions with read access |
   | `PI_ROAM_LEARNING_INTERVAL_SECONDS` | Whole seconds between checks, 60 through 86400, default 3600 |

4. Enable **Continual learning** (`pi.learning`) on the Plugins page. It ships off. Leave Search enabled.
   Check **Learning tools** in the learner's settings and leave all four tools on. To pause automatic work and
   revoke access, disable the plugin. To change trusted sessions, update the variables and restart.

## Ask an agent

In the learner or a reader, try “Search last week's chats for corrections I made about testing. Group recurring
problems by project and cite the messages.” Or ask “What review preferences have you learned, and when did they
change?” A reader can inspect history without advancing the learning queue.

Code Mode examples, each run separately

```js
return await tools.pi__learning__tools__history({ query: "testing", role: "user" })
```

```js
return await tools.pi__learning__tools__recall({ category: "skill", versions: true })
```

- `history` accepts a keyword query, session, conversation, role and Unix millisecond bounds (inclusive `since`,
  exclusive `before`). Pass `next` as `cursor` with the same filters until it is null. Pages follow index insertion
  order. Join adjacent fragments with the same session, conversation and entry. Restart pagination after a rebuild.
- `recall` returns the five most recent current items, optionally filtered by category or exact topic. Pass the last
  revision as `before` when `more` is true. Use `versions: true` to include older and retired revisions. Agents can
  consult these skills through recall. The plugin never creates executable files or changes installed skills.

## Inspect or recover a run

The server checks at startup and then once per interval. When the learner is idle it can review one batch of up to
24 messages or 18,000 UTF-16 code units from one conversation. It skips its own session. Open the learner's chat
to see each run and its tool calls. No new indexed messages means no scheduled model call.

Only the learner can call `pending({})` and `record({ token, changes })` in the same tool namespace. Pending returns
the pinned batch or null. Each of up to eight changes supplies `category` (`memory` or `skill`), `topic`, full `text`,
the `previous` revision (zero for a new topic) and an `entry` from that batch. Empty text retires a topic.
The server checks the source and revisions, then saves changes and advances progress in one transaction.

After three accepted prompts without a successful record, automatic dispatch pauses on that batch across restarts.
Check the model and tool settings. Ask the learner to review the pending batch and record its findings, using
`changes: []` if nothing qualifies. Scheduling resumes on the next check.

## Storage and coverage

One Roam server owns `server/learning.sqlite` in the Pi data directory. It holds revisions, progress and retry state.
The [Search index](../search/README.md) supplies committed user and assistant text. It fills when sessions open.
Open older sessions to catch up after rebuilding the index. This feed omits tool events, attachments and machine
telemetry. Removing a source session purges its linked revisions. Copies already seen in other chats or backups
can remain.
