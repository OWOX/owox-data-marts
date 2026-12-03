# Contexts

A **Context** is a business-domain label — for example _Marketing_, _Finance_, or _Sales_ — that you attach to Data Marts, Storages, and Destinations to group them by domain and to control which members can see them.

Contexts are managed by **Project Admins** from **Project Settings → Contexts**. Once a context exists, it can be:

- attached to any Data Mart, Storage, or Destination in the project, and
- assigned to project members to scope their visibility (see [Roles and Permissions](roles-and-permissions.md)).

> ☝️ Contexts are project-scoped. Each context belongs to a single project and is not shared across projects.

## When to Use Contexts

Use Contexts when you need to give different teams access to different subsets of project resources without giving every member project-wide visibility. Typical examples:

- A **Marketing** context groups all marketing-related Data Marts, the Storage they read from, and the Destinations that publish marketing reports.
- A **Finance** context does the same for finance assets, kept separate from marketing.

A member assigned only to the **Marketing** context will see Marketing-tagged resources but not Finance ones (subject to the rules in [How Contexts Affect Access](#how-contexts-affect-access)).

If every member should see every resource, you don't need Contexts — leave each member's role scope set to **Entire project**.

---

## Managing Contexts

Only Project Admins can create, rename, or delete contexts. Other roles can view the context list and see context badges on resources, but cannot create, rename, or delete contexts.

Open **Project Settings → Contexts** to see all contexts in the project. Each row shows:

| Column          | Description                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Name**        | The context label shown on resources, with its icon                                                                    |
| **Members**     | Project Admins and **Entire project** members on every context, plus **Selected contexts only** members assigned to it |
| **Description** | Optional Markdown description with business goals and Data Mart links                                                  |
| **Created by**  | The Project Admin who created the context                                                                              |
| **Created at**  | Creation date                                                                                                          |

![Project Settings → Contexts table listing three example contexts with their names, member counts, descriptions, and creation details](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/64e04505-faa3-4121-96b4-1092d57c2800/public)

### Creating a Context

1. In **Project Settings → Contexts**, click **+ Add context**.
2. Enter a **Name** (required, up to 255 characters; must be unique within the project).
3. Optionally click the icon tile to the left of **Name** and pick an icon (see [Context Icons](#context-icons)).
4. Optionally add a **Description** to explain what the context represents.
5. Optionally select members to assign to this context immediately.
6. Click **Create**.

![Add context panel with fields for Name, Description, and Members](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/717f7601-5999-4177-90ca-166be7d70e00/public)

You can also create a context inline from the **Contexts** field on a Data Mart, Storage, or Destination — a Project Admin sees an option to create a new context without leaving the resource page.

### Editing a Context

In the contexts list, click a row (or use the row actions) to open the **Configure context** panel. From there you can change the name, icon, description, and the set of assigned members. Changes apply immediately to all resources tagged with this context — the context's identity is preserved, so attachments remain intact.

### Context Icons

Each context shows an icon before its name, so contexts are easier to tell apart: in the contexts list, on the context badges of Data Marts, Storages, Destinations and members, and in every **Contexts** picker. Until someone picks an icon, a context shows the default tag icon.

To pick one, click the icon tile to the left of **Name** in **Add context** or **Configure context**. The picker offers the same icons as [Data Mart icons](../getting-started/setup-guide/models-canvas.md#data-mart-icons): **Recommended** icons first, then every icon of the [Lucide](https://lucide.dev/icons/) library, with search. **Reset to default** brings back the tag icon. The icon is saved with the rest of the form when you click **Create** or **Save**. Only Project Admins can change a context's icon.

Through the API, `PUT /api/contexts/{id}/icon` sets the icon (`{"icon": "lucide:megaphone"}`) or resets it (`{"icon": null}`). `POST /api/contexts` accepts an optional `icon`, and so does `PUT /api/contexts/{id}`: omit it to keep the current icon, or send `null` to reset it. An icon is a recommended key such as `purchases`, or any library icon as `lucide:<icon-name>`. The contexts list and the contexts listed on Data Marts, Storages, Destinations and Credentials return `icon`, where `null` means the default icon. MCP tools do not return context icons.

### Business descriptions and Data Mart links

Project, Context, and Data Mart descriptions show formatted text by default. Click the pencil icon (**Edit description**) to make changes. When creating a Context, the description opens directly for typing and initial focus stays on Name. **Copy as Markdown** copies the currently displayed text, including formatting and Data Mart/field links. While editing, it copies your unsaved draft. You can paste the same business context into an AI assistant or another document. Copying does not require edit permission.

Context pickers and the contexts list show a context description as one line of plain text. Open the context to read it formatted.

The editor supports Markdown. Use the formatting toolbar to insert headings, bold or italic text, links, lists, quotes, code blocks, and tables without typing the Markdown syntax yourself. Type `@` and search by title to select an accessible published Data Mart. Each entry shows the Data Mart’s icon. Then choose **Link entire Data Mart** or a specific output-schema field. Search fields by alias or technical name; calculated fields are included and marked in the list. Fields without an alias use their technical name. Hidden fields, including hidden calculated fields, and disconnected warehouse fields are not offered for reporting references. Calculated fields remain available regardless of their warehouse connection status. The Data Mart icon also appears before its link in the formatted description. The same editor is available in **Project Settings → Overview → Description** and on a **Data Mart → Overview**.

Use **Expand description** to read a long formatted description in full screen, including when you do not have edit permission. Copying Markdown remains available there. Use **Exit full screen** to return to the page.

Use **Expand description editor** to edit a long description in full screen. **Exit full screen** or **Escape** returns to the inline editor with your draft, selection, and Undo history intact. Expanding or collapsing does not save the description. If a mention picker is open, Escape handles that picker first.

For Project and Data Mart descriptions, **Save**, **Cancel**, and any available AI helper stay accessible in full screen. Save and Cancel return focus to the pencil. Context descriptions use the surrounding form's **Save** or **Create** action.

Open a Context and click **Copy link to context** to share a permanent URL. The link uses the Context ID, so renaming it does not break the link. Opening it selects the Context automatically. Project Admins can edit it; other project members can read and copy its description. The link requires access to the project and does not grant any new permissions. A deleted or unavailable Context shows **Context unavailable** with a link back to the list.

Closing a Context opened from the list returns to that list without adding a duplicate history entry. Navigating away with unsaved Context changes, including Back or closing the panel, asks whether to discard them. Choose **No, stay here** to keep editing the same draft.

Press **Escape** in the field picker to return to the Data Mart list. Press it again to close the picker and keep editing the description, including literal text after `@`. Moving the caret through an existing `@` does not reopen the picker. Tab closes it when focus moves to another control. In a Context editor, these actions keep the panel open and preserve your draft.

When editing a Data Mart's description, the current Data Mart is omitted from `@` suggestions. Project and Context descriptions can reference any accessible published Data Mart.

The link stores the Data Mart's project and resource IDs in its URL. Renaming the Data Mart keeps the link working; its written label stays as it was when inserted. Deleted or inaccessible Data Marts remain subject to the normal resource access checks.

**A mention is a reference, not a context assignment.** To attach a Data Mart, use its **Contexts** picker. Inserting a link never changes attachments, membership, or access permissions. A field reference stores the Data Mart title and field alias as its readable label, and the field’s technical name in the URL as `?field=...`. Opening it expands **Output Schema**, scrolls to the exact field, and highlights its row. For nested fields, the parent records expand too. If the field is renamed or removed later, the link still opens the Data Mart normally, without highlighting a different field or applying a search. The saved label and technical name stay unchanged; update the reference manually when necessary.

Use descriptions to explain goals, terminology, and which Data Marts supply relevant measurements. Connected AI assistants receive the complete Markdown through MCP: `get_project_context` for Project, `list_contexts` for Context, and the Data Mart discovery/details tools for Data Mart descriptions. All project members can view context descriptions; only Project Admins can edit them.

In the Project and Data Mart descriptions, click the pencil icon, then **Save** to persist changes or **Cancel** to discard them. Context descriptions are saved with their existing Create/Save form; **Done editing** returns to the formatted draft without saving the form. Selecting a suggestion or copying text does not save the description. If formatting cannot load, the description remains visible as text.

### Deleting a Context

A context can only be deleted when it is **detached from every resource and member**. If a context is still attached, the delete is blocked and the dialog lists the attachments that need to be removed first:

- _N_ Data Marts
- _N_ Storages
- _N_ Destinations
- _N_ Members

Each entry links to the corresponding list, pre-filtered by the context, so you can detach attachments quickly.

**Members** counts only members whose role scope is **Selected contexts only**: the members that show this context in **Project Settings → Members**. Project Admins are never counted. A member switched to **Entire project** keeps their context assignments, so they come back if you switch the member back; a member who becomes a Project Admin can keep them too. These kept assignments do not block the delete; they are removed together with the context.

**Data Marts**, **Storages** and **Destinations** do not count deleted ones. A deleted resource keeps its contexts, but it is no longer listed anywhere, so there is nothing to detach; its link is removed together with the context.

> ☝️ Deleting a context is final, but it does **not** delete the resources tagged with it. Resources stay; only the tag is removed.

![Delete context dialog blocked because the context is still attached to resources, listing Data Marts, Storages, Destinations, and Members with links to each filtered list](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/ca318fa5-faa5-408c-f2be-e9074d3b7e00/public)

---

## Attaching Contexts to Resources

Contexts can be attached to **Data Marts**, **Storages**, and **Destinations**. Each resource can carry any number of contexts, and a context can be attached to any number of resources.

You manage attachments from the resource itself:

- **Data Mart** → **Contexts** card on the Data Mart overview page
- **Storage** → **Contexts** section in the Storage settings form
- **Destination** → **Contexts** section in the Destination settings form

In each place, the **Contexts** picker shows every context defined in the project; check the ones that apply.

Resource lists (Data Marts, Storages, Destinations) display attached contexts as badges with their icons, and the lists can be filtered by context.

In the Data Marts list, the **Contexts** filter also offers **No context**. Pick it to find the Data Marts that are not attached to any context, alone or together with the contexts you choose. **is none of** _No context_ keeps the Data Marts that have at least one context. Click a context on a row of the Data Marts list to filter the list by that context.

![Data Marts list showing context badges on each row and a context filter dropdown in the toolbar](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/2a131338-482e-43c0-ded7-40fafe0b5000/public)

### Who Can Change a Resource's Contexts

Editing a resource's context attachments is more restricted than editing the resource itself. The rules follow the same ownership model as other resource actions (see [Ownership and Sharing](ownership-and-sharing.md)):

| Resource        | Who can edit attached contexts                        |
| --------------- | ----------------------------------------------------- |
| **Data Mart**   | Project Admin, or Data Owner with the Data Owner role |
| **Storage**     | Project Admin, or Owner with the Data Owner role      |
| **Destination** | Project Admin, or Owner (any role)                    |

Members who can edit a resource for other reasons (for example, a non-owner with the Data Owner role editing a Data Mart that is _Shared for maintenance_) cannot change its contexts unless they meet the rules above.

---

## Assigning Members to Contexts

Member–context assignment is the link that turns Contexts into an access-control mechanism. There are two equivalent ways to manage it:

- **From a member** — open **Project Settings → Members**, edit a member, and pick contexts in the **Contexts** section.
- **From a context** — open **Project Settings → Contexts**, edit a context, and pick members in the **Members** section.

Both paths write to the same assignment, so changes made in one place are reflected in the other.

> ☝️ Assigning a member to a context only takes effect when their **Role scope** is set to **Selected contexts only**. See the next section.

![Configure member panel with the Data Owner role, Role scope set to Selected contexts only, and the Assigned contexts field](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/76120347-461f-4811-8dad-45fb3ad10c00/public)

---

## How Contexts Affect Access

Each non-admin member has a **Role scope**, set in **Project Settings → Members**:

| Role scope                 | Effect                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Entire project**         | The member sees every shared resource in the project, regardless of context assignments. This is the default.                     |
| **Selected contexts only** | The member sees a shared resource only if the resource is attached to **at least one** of the contexts the member is assigned to. |

Project Admins always have project-wide access. The role-scope setting and context assignments are not applied for admins.

> ☝️ **Ownership overrides context filtering.** A member always sees resources they own — Data Owner of a Data Mart, Owner of a Storage or Destination — even if no context overlaps, and even if their scope is **Selected contexts only**.

### What "Selected Contexts Only" Applies To

The context filter applies to non-owner visibility of:

- **Data Marts**
- **Storages**
- **Destinations**
- **Reports** (visibility follows the parent Data Mart, as documented in [Ownership and Sharing](ownership-and-sharing.md#report))

Triggers do not have their own visibility — they follow their parent (Data Mart or Report).

### Members Assigned to Zero Contexts

A member with role scope **Selected contexts only** and no contexts assigned is a valid state. They simply have no shared, non-owner access through context matching. They keep access to anything they own.

### What Changes When You Re-Tag a Resource

Adding or removing a context on a resource immediately changes who can see it:

- **Adding a context** to a resource grants visibility to every **Selected contexts only** member who is assigned to that context.
- **Removing a context** revokes visibility for any such member who relied on that context for the overlap (provided no other context overlap remains and they are not an owner).

To check the result for a specific Data Mart, open its **Overview** tab: [Who has access to this Data Mart](ownership-and-sharing.md#see-who-has-access-to-a-data-mart) shows who has access to it, who doesn't, and why.

---

## Related

- [Managing Project Members](members.md) — invite members, change role and scope.
- [Roles and Permissions](roles-and-permissions.md) — what each role can do, independent of contexts.
- [Ownership and Sharing](ownership-and-sharing.md) — the other two layers that determine resource access.
