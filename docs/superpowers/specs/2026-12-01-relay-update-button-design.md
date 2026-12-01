# Update Relay from its panel (design)

Owner, 1 Dec 2026: "i want update button on plugin to update the relay"; design approved ("yes").

## Why

Updating Relay meant two CLI commands and a restart. The owner wants one button in the panel.

## What OpenCode already does (tested 1 Dec, stock 2.3.0 CLI, Windows, scratch folders)

- `plugin.check` marks a package plugin `outdated`, and `plugin.update` downloads the newest version and reloads the plugin (114 s), only for a target that is not a fixed version: `relay-opencode@latest` moved from 0.2.2 to 0.2.3.
- A fixed target (`relay-opencode@0.2.2`) is never outdated, and an update leaves it as it is.
- A running server does not download a config entry naming a version it does not have, so rewriting the version in the config is not a way to update.

## Approaches

1. **OpenCode's own check and update, called from the panel (chosen).** Relay makes no network request of its own (OpenCode asks npm), writes no file, and the reload is OpenCode's.
2. Relay asks npm and rewrites the version in the config: Relay would stop loading until something downloads the new version.

## Design

- The panel's last row, beside the version and Refresh. When the panel opens on a project, it reads OpenCode's plugin list; for an install that can update, it asks OpenCode's check once.
- **Up to date:** "up to date" after the version.
- **A newer Relay:** an **Update Relay** button and a line: about two minutes, Relay reloads, best when no chat is working. While it runs: "Updating Relay…"; then done, or the error.
- **Fixed version:** a line saying it cannot update itself, with the two commands that switch it to `@latest` once.
- **Installed from a folder, or the check failed:** nothing.
- The README installs `relay-opencode@latest` from now on.

## Left to the builder

Wording, and where exactly the lines sit in the last row.
