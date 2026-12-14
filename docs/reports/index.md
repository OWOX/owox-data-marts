# Reports

A **Report** delivers a Data Mart's output to a Destination — for example, a Google Sheets tab. Reports are how business users consume the data that analysts prepare.

## What Reports do in OWOX

A Report connects one [Data Mart](../data-marts/) to one [Destination](../destinations/). Business users get fresh, trusted data in the tool they already use. Analysts keep control over the query logic behind it.

Reports move data in two modes:

- **Push mode** — OWOX delivers [Data Mart](../data-marts/) data to the Destination on a manual or scheduled run. Google Sheets, Email, Slack, Microsoft Teams, and Google Chat work this way.
- **Pull mode** — the Destination asks OWOX for the data when a user opens or refreshes it, and OWOX reads the [Storage](../storages/). Data Studio and Excel work this way.

## How Reports fit the workflow

[Sources](../connectors/) fill a [Storage](../storages/), Data Marts define business-ready data on top of it, and Reports publish that data to Destinations. A Report is the last step of the OWOX Data Marts workflow.

Each Report belongs to one Data Mart and one Destination. One Data Mart can have many Reports with different schedules.

## When to use Reports

- Business users need current numbers in Google Sheets without asking an analyst.
- A dashboard should refresh on a schedule instead of manual exports.
- Different teams need the same Data Mart in different tools or tabs.
- You want to deliver data to Email, Slack, Microsoft Teams, or Google Chat.

## Get started

1. Publish a [Data Mart](../data-marts/).
2. [Add a Destination](../destinations/) for the tool your team uses.
3. On the Data Mart page, create a Report and pick that Destination.
4. Add a [Report Trigger](../getting-started/setup-guide/report-triggers.md) to refresh it on a schedule.

Pull-based Destinations work differently. For Data Studio, turn on the **Available in Data Studio** switch instead of creating a Report. Excel reports are created in the Excel add-in. You cannot schedule either one — the tool reads the data itself.

## Update a Report after each data load

For a Report on a [Connector](../connectors/) Data Mart, turn on **Update after each data load** in the **Automate Report Runs** section of the report form. The Report then runs as soon as new data lands, so you don't need a schedule that guesses when the load finishes.

The switch is available for Google Sheets, Email, Slack, Microsoft Teams, and Google Chat Reports. It is not shown for Data Studio or Excel, which read the data themselves.

How it works:

- The Report runs after every load that completed for at least one account, including partial loads and manual runs. A load that completed for no account does not run it.
- A history load (backfill) delivers once, when its last part finishes. A history load that you stop or cancel delivers nothing.
- A load starts at most one run per Report. If a load completes while the Report is running, the Report runs once more after the current run finishes. If the Report is only waiting to run, that run already uses the new data.
- If the Report also has a [Report Trigger](../getting-started/setup-guide/report-triggers.md), it delivers on both the schedule and each load.
- With **Always** sending, every run posts a message.
- A new Report created with the switch on delivers right away if the Data Mart's last load has already finished with data.
- Runs act as the user who turned the switch on. Saving the Report with a different Destination assigns the switch to the user who saved it.

If that user leaves the project, each load ends in a failed report run, and the usual [failure notification](../notifications/notification-settings.md) is sent. To fix it, a project member who can edit and run the Report saves the Report with the switch off, then saves it again with the switch on. Like scheduled runs, these runs check project membership only, so losing access to the Destination alone does not stop delivery.

## Learn more

| Need                                       | Read                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Schedule automatic report refreshes        | [Report Triggers](../getting-started/setup-guide/report-triggers.md)                         |
| Aggregate data before delivery             | [Report Aggregations](../getting-started/setup-guide/report-aggregations.md)                 |
| Create a Google Sheets report              | [Your First Data Mart, Step 5](../getting-started/first-data-mart.md#step-5-create-a-report) |
| Get alerts about failed or successful runs | [Notification Settings](../notifications/notification-settings.md)                           |
| Core terms and how entities relate         | [Core Concepts](../getting-started/core-concepts.md)                                         |
