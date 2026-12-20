# Ponytail hook for DeepSeek Harness

DeepSeek Harness has no external hook manifest, so Ponytail ships as a native
DSH Cordis plugin bundle inside the `ponytail` skill (`dsh-plugin/`).

It hooks three native DSH lifecycle events:

- **`agent/created`** (`SessionStart`): activates your default Ponytail level
  (`lite` / `full` / `ultra`, or stays silent when `off`) and preserves the
  session's live level across compaction.
- **`agent/pre-step`** (`UserPromptSubmit`): handles `/ponytail [lite|full|ultra|off]`,
  `/ponytail default <level>`, `"stop ponytail"`, and `"normal mode"`, delivering
  the switched level's ruleset inline.
- **`subagent/start`** (`SubagentStart`): injects the active Ponytail ruleset
  into newly spawned subagents (respecting `PONYTAIL_SUBAGENT_MATCHER`).

## Install

1. Install the Ponytail skills and plugin bundle:
   ```bash
   npx -y github:alysonhower/ponytail install --providers=dsh --global --yes
   # or for the current project:
   npx -y github:alysonhower/ponytail install --providers=dsh --project --yes
   ```
2. Open **Plugins** in DeepSeek Harness, choose **Add plugin**, and select:
   - Global: `~/.dsh/skills/ponytail/dsh-plugin` (or `$DSH_HOME/skills/ponytail/dsh-plugin`)
   - Project: `<project>/.dsh/skills/ponytail/dsh-plugin`
