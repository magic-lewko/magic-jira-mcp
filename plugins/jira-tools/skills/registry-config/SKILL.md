---
name: registry-config
description: Set up or refresh a project's decision and question register profile - the Jira ids of the register issue types, statuses, fields, transitions and link types, stored in Jira for the whole team - ALWAYS with a preview and explicit user confirmation before saving. Use when the user says "/registry-config", "set up the decision register", "configure decisions and questions for PROJ", "the register tools do not show up", "refresh the register profile", or when a register tool says a role is not in the register profile.
---

Set up the register profile of a Jira project. Respond in the user's language. Request: $ARGUMENTS

The profile lives in Jira (the `jira-tools` project property, key `registry`): one save covers everyone who uses jira-tools on the project. The register tools (add_decision, add_question, open_questions, how_it_is_now and the others) work only in a project with a profile, and they refuse when a role they need is missing.

## Hard rules

- **NEVER call `set_registry_profile` with `dry_run: false` before the user confirms the preview.**
- Never guess a role. When the tool lists a role as not matched, ask the user to pick one of the candidates it listed (AskUserQuestion). Pass the pick in `names` — the role path as the key and the candidate's name, or its id when two candidates share a name.
- A refusal for missing permission (Administer Projects) → relay it and STOP. Only a project admin can save the profile.

## Steps

1. **Project**: the argument, else the project the user names, else `defaultProject` from `~/.config/jira-tools/config.json`. Ask when none is clear.
2. **Current state**: `get_registry_profile`. When the user only wants to see it, show it and stop.
3. **Discovery**: `set_registry_profile` with `dry_run: true` (no samples yet).
4. **Unmatched roles**: for each line under "Not matched", ask the user which candidate it is. Collect the picks into `names` and run the dry run again with them. Repeat until no issue type, status, field or link type is unmatched, or the user says a role does not exist on this instance.
5. **Transitions**: they are learned only from sample issues, per their current status. Look at "Still missing" for `transitions.<role> from <status>`. Ask the user for one register issue in each missing status (Proposed, In force, Superseded, Partially superseded, Open, Resolved) — or find them yourself with `search_issues` using the type and status ids of the preview. Run the dry run again with `samples`. Unmatched transitions are asked like other roles (step 4).
6. **Confirm**: show the final preview and ask a SHORT question that refers to it: save this register profile for <PROJECT>?
7. **Save**: the same call with `dry_run: false`. Relay the result.
8. **Check**: `check_registry_profile` with the samples you used. Relay any problem. A superseded or partially superseded sample reports "not editable by workflow (expected)" — that is not a problem.
9. **Remind** in one line: the register tools now show for this project; a client that does not refresh its tool list needs a restart of the server.
