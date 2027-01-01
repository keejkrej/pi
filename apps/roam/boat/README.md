# Personal Pi Roam hub

Railway runs Roam and its session workers. One persistent volume mounted at `/data` holds the Pi, message index,
machine registrations, relay audit, GitHub App configuration and learning ledger. Use one hub replica. The hosted
machine picker and machine connectors accept only the relay kind. A standalone conversation with no machine can
chat. Shell and file operations need a connected machine. An offline Windows relay never falls back to Railway.

## Sign in and install an agent

From the repository root, use Node 26.15.1 or later and sign in to the Railway CLI as the project owner.

```sh
railway login
node apps/roam/boat/cli.mjs login
node apps/roam/boat/cli.mjs install
```

Login opens a one-use owner link. Use `login --alias` for the Railway address or `login --web` for the custom domain.
The two origins have separate browser sessions. Never share an owner link. For another server set `PI_HUB_PROJECT`
to its Railway project ID. The CLI reads variables for service `hub` in `production`.

Run `install` on each computer. It enrolls the hostname by default, or takes a unique name after `install`.
The CLI checks the pinned pi-env package digest and installs the official agent as a user service. Use a
stable Node installation on the machine. The hub remembers its executable path for commands. Use `relay` to
run in the foreground instead, with no installed service. State lives under `~/.pi-roam-relay/<project>`.
Keep it private. The gateway implements owner-only machine channels, enrollment codes, refresh and revocation.
It does not offer Radius accounts, sharing, public tunnels or a model gateway.

For an existing registration on a remote computer, use `list` to find its ID. Pipe the output of
`pair <id> [absolute-node-path]` over SSH to the machine's pinned `pi-env install --gateway https://YOUR-HUB
--code-stdin --service-name pi-roam-agent --state /absolute/path/to/pi-roam-agent`. The code expires after ten
minutes. Redeeming it disconnects the previous agent, keeping the ID, projects and sessions. Verify with
`check <name>` and disable the previous relay service. Only unconverted machines can use the legacy relay.
Use `rename <id> <name>` to relabel a machine or `revoke <id>` to disconnect and retire it.

**Each relay grants command execution and file access as its OS user.** This includes the user's Git credentials,
other signed-in CLIs, and files outside the project. Enroll only trusted computers and keep the hub private.
The hosted agent uses the provider connection configured in Roam. Sign in to Git separately on your own machines.

## Projects and GitHub

Open the owner profile and choose **Connect GitHub**. Register a private app on GitHub and install it on selected
repositories. Choose read-only unless you need to push. For a write-capable app each repo still needs its own
**Allow push** grant on the hub. Open **Wake Boat** first if you need to browse folders on a stopped sandbox.

Use **Clone / read** to put a checkout in `/home/user/repos/OWNER/REPO`. Make a project at that folder. Existing
checkouts with the same origin keep their contents. An untouched model in the project form follows Global. A project
model you explicitly choose overrides Global. A single conversation's model change only updates that conversation.

Railway stores the app key encrypted with a key derived from `PI_HUB_ADMIN`. Keep that variable with backups.
The local Git helper requests a short-lived installation token for its exact repository when needed. All code on
the shared Boat VM can exercise that machine's grants. **Revoke** blocks future tokens. Remove the installation on
GitHub to withdraw access there as well. Existing clones remain on disk.

## One shared Boat

`node apps/roam/boat/cli.mjs boat` provisions one small sandbox named `pi-roam` with snapshots and no account
environment, or reuses the enrolled one. `resume` and `clone OWNER/REPO` require an existing sandbox.
The CLI clone is for public repositories. Use the profile for private repositories. Separate folders isolate
checkouts but share an OS account. Use worktrees when changing one repository concurrently.

For automatic wake, set `PI_BOAT_MACHINE` to the registered device ID, `PI_BOAT_SANDBOX` to its sandbox ID and
`PI_BOAT_KEY` to a sandbox-restricted key with `sandbox.read`, `sandbox.update` and `sandbox.resume`. Renew before
expiry. Enable the relay as a user service in the VM for cold boots. The current deployment uses the
`pi-roam-agent.service` user unit and the VM's Node executable. Preserve the relay files and automatic snapshots.

The hub sets a 15-minute Boat auto-stop deadline, refreshed on agent execution, commands, writes and attached
terminals. Close idle terminal attachments to let the machine sleep. A detached job that has no tracked request
may be stopped. Archiving one chat leaves the shared sandbox available to other chats. A worker requesting its
execution environment can wake it. The hub never creates a replacement automatically. A cold resume restores disk,
and processes may have exited. Push important work to Git before snapshot retention expires.

## Command recovery

Worker shell and argv commands run in a kept pi-env terminal. A small Node program runs the command through
pi-env with its usual pipes, timeout and process cleanup. It buffers binary output frames in a private temporary
directory on that device until collection. Space used depends on command output. If the machine loses connectivity,
the hub finds the same terminal by job ID and reads the remaining bytes. It never retries a launch after dispatch.
Cancel requests wait for reconnection if necessary. A machine reboot, a stopped VM, or a service manager killing
its entire process group can end execution. Check unknown outcomes before retrying commands with side effects.

A hosted bash call saves its job ID before dispatch. After a worker or hub restart, the conversation continues
automatically. A completed command supplies the saved result and exit code. A running command returns an
interruption with its job ID and the last 8 KiB of output. The model can use `shell_job` to check status,
wait up to 30 seconds or request cancellation. These controls require bash access in the original session,
conversation and machine. A missing result calls for checking the machine before retrying. Recovery never
launches a command, even if the request was still pending. Interrupted file calls warn the model that the
operation may have partially run. A new attempt requires a new tool call.

The hub stores dispatch state and command output frames in `commands.sqlite` on the volume. Output can contain
secrets and consumes volume space until removed. The owner CLI shows the last 100 jobs with unfinished ones
first (`jobs`), status and the last 64 KiB of combined output (`output <id>`), and accepts cancellation
(`cancel <id>`). The model's existing output limits still apply. Interactive pipes, HTTP and Git bootstrap
operations keep their usual connection lifetime.

## Operations

With the same CLI use `list`, `check <hostname>`, `check Boat`, `events` and `stats`. A check runs hostname on an online
machine. The last 200 relay events show machine, channel, time, operation, request ID and frame size. They omit
command bodies and output. This records pi-env operations. It cannot observe every subprocess, file write or network
request inside a program. Use the session timeline for agent activity. See [Continual learning](../plugins/learning/README.md)
for querying chat history, the hourly learner, privacy and the retry limit.

The production service needs a random `PI_HUB_ADMIN` of at least 48 characters, HTTPS on port 8080, the mounted
volume and a Railway service domain. For a custom domain keep the service domain in `PI_HUB_ALIAS` and put the custom
hostname in `PI_HUB_DOMAIN`. The stage script overlays the selected source files on a pinned upstream base.
Run from the repository root in PowerShell with the correct Railway project linked.

```powershell
$stage = node apps/roam/boat/stage.mjs
railway up $stage --path-as-root --no-gitignore --detach --service hub
```

Check `/_boat/health` and `stats` after rollout. Back up the entire volume consistently and the protected service
variables separately. The service uses SQLite on a single volume. It has no automatic cross-region replica.
