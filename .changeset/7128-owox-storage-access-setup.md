---
'owox': minor
---

**Faster OWOX Storage creation, without a false access failure**

When you created an OWOX Storage, you waited about a minute with no feedback. After that, the storage often showed **Access validation failed** for a few more minutes, although nothing was wrong: Google needs 1 to 5 minutes to apply the access of a new storage. Now OWOX creates the storage in about 10 seconds. The storage shows **Setting up access** until its access is ready, and then it becomes valid without a page reload.

- A Data Mart run that you start in this time waits for the access and does not fail.
- An AI agent on MCP gets the same information: `create_owox_storage` says that OWOX sets up the access, and `validate_storage_access` returns `setting_up` until the access is ready.

See [OWOX Storage](../../docs/storages/supported-storages/owox-storage.md).
