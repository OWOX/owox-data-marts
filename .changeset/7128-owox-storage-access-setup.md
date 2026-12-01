---
'owox': minor
---

**Faster OWOX Storage creation, without a false access failure**

When you created an OWOX Storage, you waited about a minute with no feedback. After that, the storage often showed **Access validation failed** for a few more minutes, although nothing was wrong: Google needs 1 to 5 minutes to apply the access of a new storage. Now OWOX creates the storage in about 10 seconds. The storage shows **Setting up access** until its access is ready, and then it becomes valid without a page reload.

- Until the access is ready, an action that reads the storage, for example a save of a SQL Data Mart, a data preview or a report run, asks you to try again in a minute. You can set up a connector at once: a connector run that starts in this time waits for the access, and its log shows the wait.
- An AI agent on MCP gets the same information: `create_owox_storage` says that OWOX sets up the access, its other tools return the same message, and `validate_storage_access` returns `setting_up` until the access is ready.
- The SQL editor of a Data Mart on an OWOX Storage says that the query is in GoogleSQL, and links to the syntax and functions.

See [OWOX Storage](../../docs/storages/supported-storages/owox-storage.md).
