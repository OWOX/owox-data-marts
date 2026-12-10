# Managing Project Members

Project members are people who have access to your project. Each member has a role that controls what they can do — see [Roles and Permissions](roles-and-permissions.md).

In OWOX projects, only **Project Admins** manage the member list (invite, role change, remove) from **Project Settings → Members**.

> ☝️ Notification receivers are synchronized with the current member list and role eligibility. If a member is removed, or downgraded from **Data Owner** to **Business User**, they are removed from receiver lists.

![Project Settings Members page showing the list of project members with their names and roles](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/9449c7c1-6010-4211-e4da-f88f0b413900/public)

## Invite a Member

1. In **Project Settings → Members**, click **Invite member**.
2. Enter the email, pick a role and, for a **Data Owner** or **Business User**, the access scope.
3. Click **Send invitation**.

In OWOX-managed projects, the person gets an email from OWOX Data Marts right away. It names the project, who invited them, and their role. The **Accept invitation** button opens the project, where they sign in with the invited email.

If the email can't be sent, the invitation still stands and a notice names who didn't get it. Send them the project link yourself.

In self-hosted installations, you get a one-time invitation link to copy and share instead.

## Invite Teammates After Sign-Up

When you sign up for OWOX and become the only admin of your new project, the sign-up questionnaire is followed by an invite step, so the teammate who will set the project up can join right away:

1. Type a teammate's email and press **Enter**. Repeat for everyone you want to invite, or paste a list of emails.
2. Pick a role. **Data Owner** is selected by default; **Project Admin** and **Business User** are also available. Every invitation gives access to the entire project.
3. Click **Send invite**, or **Skip for now** to go straight to the app.

The step is shown once. Later, invite members from **Project Settings → Members**.

## User Provisioning

User Provisioning controls what happens when a new user from the same corporate domain signs in to an OWOX-managed project.

The setting is configured per BI project in **Project Settings → Members**. It is available for OWOX-managed identity provider projects that are linked to an Organization.

### Automatic provisioning

- New users whose corporate domain matches the Organization domain are added to the Organization main project automatically.
- The **Default Role** setting controls the project role assigned to those users.
- A new project starts with **Data Owner** as the Default Role. An older project keeps its current Default Role until a Project Admin changes it.
- The default access scope is **Entire Project**.
- Project Admins can choose **Selected Contexts** and select particular contexts. This context scope is applied inside OWOX Data Marts and is not stored in analytics.

### Manual provisioning

- New users whose corporate domain matches the Organization domain are signed in to the Organization main project with no project roles.
- They can open only the **Request access to existing project** page until a Project Admin approves their request.
- On that page, they can request a role for the main project or create a separate project instead.
- Creating a separate project lets the user continue working while the access request is pending.
- When they request a role, every Project Admin of the project gets an email from OWOX Data Marts with who asked, for which project and for which role. Its **Check request** button opens **Project Settings → Members**, where the request is listed under **Access requests** to approve or decline. Asking again for the same role while the request is pending doesn't send another email.
- When an admin approves the request, the user gets an email with the project and the granted role. Its **Join now** button opens the project.
- Both emails are sent even if the recipient turned off email notifications.

Public email domains are ignored for Organization matching. For Google sign-in, the verified hosted domain is preferred when it is available; otherwise OWOX falls back to the user's email domain. Email and Microsoft sign-in use the email domain fallback.

## Created By

Resources keep a creator reference (`Created By`) that does not change after creation.

This applies to Data Marts, Storages, Destinations, Reports, Scheduled Triggers, and Runs.

**Where it appears:**

- **Data Marts, Storages, Destinations, Reports**: sortable `Created By` column in list views, and in the **Details** section of each resource's page
- **Run history**: inline `by [member name]` when a creator profile is available

![Resource list view with a sortable Created By column showing which member created each resource](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/c53dcd3d-3bbd-4547-a5a3-f8dd2450de00/public)

## Initial Ownership

By default, creator and initial owner are the same:

- Data Mart → creator becomes **Data Owner**
- Storage → creator becomes **Owner**
- Destination → creator becomes **Owner**
- Report → creator becomes **Owner**

When creating a Storage, Destination, or Report, you can assign owners directly during setup instead of relying on the default.

Scheduled Triggers do not have dedicated ownership. Access to them follows the same rules as their parent Data Mart or Report.

![Data Mart Overview tab with the Data Owner in the Ownership section and the creator in Details → Created By](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/64584a37-218a-41f9-aa30-e828cf9b1c00/public)

## Member Removal Impact

When a member leaves the project:

- Resources are not deleted.
- The **Created By** record is kept — it is never deleted.
- The member's name is no longer shown in the interface; the **Created By** field displays `—` instead.
