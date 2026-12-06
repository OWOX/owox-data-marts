# Pattern-based Data Mart

Use this option when your data is spread across multiple similarly named tables, such as daily partitions (e.g., `events_20250731`, `events_20250801`, etc.).  
A pattern-based Data Mart lets you query all of these tables as a unified dataset using a wildcard — without manually listing each one.

Note: You need a data storage available for the data mart setup. Here is [how to add a data storage](../../storages/manage-storages.md)

To switch an existing Data Mart to this type, see [Change the Input Source](../core-concepts.md#change-the-input-source).

## Patterns Examples

This is commonly used with:

- GA4 BigQuery export tables → `events_*`
- GA4 export for 2025 → `events_2025*`
- Time-based tables by date or month → e.g. `ads_202507*`, `clicks_202503*`
- Any system that creates one table per day

## Step 1: Create a New Data Mart

- Click **+ New Data Mart**
- Give it a descriptive title, e.g. `Events`
- Select your **Data Storage** (BigQuery or Athena)
- Click **Create Data Mart**

![Pattern Based Data Mart - 1](../../res/screens/pattern-based-data-mart-1.png)

## Step 2: Enter Pattern Details

In the **Input Source** section:

- Set **Definition Type** to `Pattern`
- Enter a wildcard pattern to match multiple tables, such as:  
  `project.dataset.table_*` → will match all tables starting with `table_`

![Pattern Based Data Mart - 2](../../res/screens/pattern-based-data-mart-2.png)

Click **Save**

Once saved, the **Output Schema** will be generated automatically with the:

- Field names
- Data types

![Pattern Based Data Mart - 3](../../res/screens/pattern-based-data-mart-3.png)

You can now:

- Add **aliases** (business-friendly names)
- Write **descriptions** for each field
- Add a **description** to the Data Mart itself
- Specify **join keys**

Then click **Publish Data Mart**

![Table Based Data Mart - 4](../../res/screens/table-data-mart-publish.png)

## Step 3: Add a Destination

You can export the results to:

- **Google Sheets** → Set up destination, choose refresh schedule, and filters
- **Data Studio**
- **OData** for Excel, Power BI, Tableau (coming soon)

Each destination will reuse the same Data Mart — no need to duplicate logic. You can share the same logic across multiple tools.

To do this:

First, make sure your project has a Destination. If it has none, create one under **Destinations** in the left sidebar — see [Adding a New Destination](../../destinations/manage-destinations.md#adding-a-new-destination). You can also click **Connect Google Sheets** on the Data Mart's empty **Destinations** tab.

Open the **Destinations** tab of your Data Mart.

![Data Mart page with the Destinations tab highlighted by a red arrow. A Google Sheets Destination block shows an empty report table with the message "Create your first report for this destination"](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/699f51fe-c6f1-46e7-4f5a-14c205163e00/public)

In your Destination's block, click **+ New Report**.

![Destinations tab of a Data Mart. A red arrow points to the New Report button inside the empty report table of a Destination block; a second New Report button sits in the block header](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/d0f8bb3e-44e2-4b84-3634-7654ca9c8f00/public)

Then fill in the report form:

1. Give your report a name, e.g., `Website Visitors`
2. Select a destination
3. In **Document Link with Sheet ID (GID)**, paste a link to an existing tab. Or click **+ New Sheet** to create a spreadsheet
4. For an existing spreadsheet, share it with the email shown under **Share document with**, and give it **Editor** access
5. Click **Create & Run report**. To save without running, open the dropdown next to the button and select **Create new report**

![Create new report form for a Google Sheets Destination with the Title, Destination, Share document with, and Document Link with Sheet ID (GID) fields. A New Sheet button sits next to the link field, and the Create & Run report button at the bottom has a dropdown arrow](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/6131b226-2298-42da-8481-438a861b2f00/public)

You can now:

- Run report  
- Edit report  
- Open document  
- Delete report

![Table Based Data Mart - 6](../../res/screens/SQL-Based-DataMart-Run-Report.png)

## Step 4: Set Triggers

You can automate updates by setting a [Trigger](report-triggers.md) to refresh the data on a schedule.

Go to the **Triggers** tab → Click **+ Add Trigger**

- Choose **Trigger Type**: `Report Run`
- Set schedule:
  - **Daily** → Choose time and timezone
  - **Weekly** → Select days of the week, time, and timezone
  - **Monthly** → Select dates, time, and timezone
  - **Interval** → e.g., every 15 minutes
- Click **Create trigger**

![Table Based Data Mart - 7](../../res/screens/SQL-Based-DataMart-Trigger.png)

You can also open the **Run History** tab to view execution logs, status, and timestamps.

## Related Pages

- [Scheduling Reports Updates →](report-triggers.md)
- [Adding More Report Destinations →](../../destinations/manage-destinations.md)
- [Create Connector-Based Data Mart →](connector-data-mart.md)
- [Create SQL-Based Data Mart →](sql-data-mart.md)
- [Create Table-Based Data Mart →](table-data-mart.md)
- [Create View-Based Data Mart →](view-data-mart.md)
