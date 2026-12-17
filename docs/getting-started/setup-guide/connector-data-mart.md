# Connector-based Data Mart

Use a connector-based Data Mart when you want to collect data directly from a platform API like Facebook Ads, TikTok Ads, LinkedIn Ads or other available data sources (or your own custom connector) into any of the supported Data Storages.

You’ll need a data storage available for the data mart setup. Here is [how to add a data storage](../../storages/manage-storages.md)

## Step 1: Choose the platform

Click **+ New Data Mart**.

Give it a friendly Title, e.g., `Facebook Ads | Creatives`.

Select the **Data Storage** from the list.

Click **Create Data Mart**.

![Create Data Mart-1](../../res/screens/Connector-Based-DataMart-1.png)

In the **Input Source** panel, select **Definition Type – Connector**. Click **Setup Connector**.

![Create Data Mart-2](../../res/screens/Connector-Based-DataMart-2.png)

Select the platform you want to connect to (e.g., [Facebook Ads](../../../packages/connectors/src/Sources/FacebookMarketing/README.md), [TikTok Ads](../../../packages/connectors/src/Sources/TikTokAds/README.md)) from the list of available connectors and click **Next**. Connectors built in your project are listed under **Custom Connectors**; to build one, see [Connector Builder](../../connectors/connector-builder.md).

![Create Data Mart-3](../../res/screens/Connector-Based-DataMart-Platform-Select.png)

## Step 2: Configure parameters

Each connector has a set of required parameters. The most common ones include:

| Parameter                  | Description                                               |
| -------------------------- | --------------------------------------------------------- |
| `account_id`               | ID of the ad account or business you're pulling data from |
| `start_date`               | Start date for the data import                            |
| `end_date`                 | End date for the data import                              |
| `reimport_lookback_window` | How many days of data to re-import during each run        |
| `max_fetching_days`        | Max days per API call to avoid rate limits                |
| `cleanup_to_keep_window`   | How many days of data to keep before automatic cleanup    |

📌 Some connectors may have additional parameters — see their setup guides.

The form shows the **Credential** field first. Select the Credential (see [Step 3](#step-3-add-access-credentials)) before you fill in the parameters. For many connectors, a parameter such as the ad account ID is a list. The list loads after you select the Credential, and shows the accounts that this Credential can see. Pick one or more values from the list. To use a value that is not in the list, type it and choose `Use "<text>"`. A list shows the first 2,000 values and then says `Shows the first <count>. Type a value that is not in the list.` The Google Sheets list shows the first 1,000 spreadsheets. When the list of a required field holds one value, the form fills it in and shows a line such as `Only account available.`

Some parameters use a fixed list of values. Choose these before moving to field selection, especially when the parameter changes the reporting grain. For example, TikTok Ads **Data Level** changes which fields are required for performance endpoints.

![Create Data Mart 4](../../res/screens/Connector-Based-DataMart-Connector-Config.png)

## Step 3: Add Access Credentials

Each connector requires authentication. Here is how you can obtain the keys for each of the ad platforms and save them in a Credential:

- [Facebook Ads](../../../packages/connectors/src/Sources/FacebookMarketing/CREDENTIALS.md)
- [TikTok Ads](../../../packages/connectors/src/Sources/TikTokAds/CREDENTIALS.md)
- [Linkedin Ads](../../../packages/connectors/src/Sources/LinkedInAds/CREDENTIALS.md)
- [X Ads](../../../packages/connectors/src/Sources/XAds/CREDENTIALS.md)
- [Microsoft Ads](../../../packages/connectors/src/Sources/MicrosoftAds/CREDENTIALS.md)
- [Reddit Ads](../../../packages/connectors/src/Sources/RedditAds/CREDENTIALS.md)
- [Criteo Ads](../../../packages/connectors/src/Sources/CriteoAds/CREDENTIALS.md)
- [Open Exchange Rates](../../../packages/connectors/src/Sources/OpenExchangeRates/CREDENTIALS.md)
- [Other platforms](https://github.com/OWOX/owox-data-marts/tree/main/packages/connectors/src/Sources)

A configuration selects a **Credential** instead of holding a key. Select one that fits the connector. If none fits, the field shows the provider options in place: sign-in first (for example **Continue with Facebook**), then **Manually** for a key. A key needs a click on **Add Credential**. If Credentials exist, click **+ Create new Credential** to add one beside the configuration. The new Credential is selected. A new configuration selects the Credential that you chose last for a new configuration of this connector in this browser. If there is none, it selects the only fitting Credential. Create and manage Credentials on the **Credentials** page; see [Source providers](../../project/credentials.md#source-providers). To check or change a Credential that you can maintain, point to it in the field's list and click the open icon: it opens on the **Credentials** page in a new tab.

To set up a Data Mart like one you already have, click **Reuse from another Data Mart** and pick a Data Mart with the same source. The configuration gets the same Credential and settings, such as account IDs. If that Data Mart's Credential is not available to you, only the settings are copied, and you select a Credential yourself. No key is copied: Data Marts that share a Credential all get its new values when you replace them once.

## Step 4: Customize export schema

Once the connector and parameters are set, click **Next** to select the node you want to import in this data mart.

Each connector includes one or more data nodes. For example, Facebook Ads has nodes like:

- `ad_accounts`
- `ad_accounts/insights`
- `ad_accounts/campaigns`

👉 **Create a separate Data Mart for each node** you want to pull data from.

Next, click **Select all** or select just the fields you want to store in your data warehouse. Required unique-key fields stay selected because the connector needs them to merge data correctly. Some connectors adjust these required fields based on the parameters selected in the previous step.

![Create Data Mart 5](../../res/screens/Connector-Based-DataMart-Schema-Setup.png)

## Step 5: Set up the target in your storage

Enter **dataset name** for your data storage (e.g., dataset name for BigQuery) where the connector can load the data. The dataset will be created automatically if it doesn't exist.

The **table name** will be created automatically based on the selected node name, for example:  
`ad_account_adcreatives`

Don’t forget to:

- Click **Save & Run** at the end of the setup wizard. It saves the settings, publishes the Data Mart and starts the first import.
- To only save, click **Save** in the menu next to the button.
- To start the first import later, click **Publish & Run Data Mart** in the page header.

To load data again later, use the **Manual Run** button. It sits in the header of the **Input Source** card on the **Data Setup** tab. You can start a run while the card is collapsed.

![The Data Setup tab of a published connector Data Mart, with the Manual Run button in the Input Source card header](../../res/screens/Manual-run.png)

After the first run, you’ll see that the **Output schema was generated automatically**.

Until a run loads a field, the **Output Schema** lists it as waiting for a run. This also applies to fields that you add to the connector later.

Each field includes:

- Name
- Data type
- Join key metadata
- Description

Next, you can add **business-friendly names** to improve usability later in BI tools as aliases.

![Create Data Mart 7](../../res/screens/Connector-Based-DataMart-Output-Schema.png)

> 💡 Tip: Add a description to the Data Mart itself so you always know what that is all about.

![Create Data Mart 8](../../res/screens/Connector-Based-DataMart-Description.png)

Also you can check the **Run History** tab for logs and results

### If a restart stops a run

A deploy or restart of OWOX Data Marts can stop a connector run before it finishes.
**Run History** continues to show the run as **Running**.
OWOX starts the same run again, usually within a minute, and the data it already loaded stays in the storage.
You do not need to do anything.

Until the run finishes, OWOX does not start another run of the same Data Mart.
To stop the run, cancel it in **Run History**.

### Backfill a custom period

Choose **Backfill (custom period)** in the **Manual Run** sheet to reload a date range from the source.

Pick any past period that starts on or after 2000-01-01. The form shows how many days it covers.
A period of up to 31 days is one run. OWOX loads a longer period in consecutive parts, one calendar month per run.
The first and last parts cover only the days you picked: 1 January – 15 April loads as
1–31 January, 1–28 February, 1–31 March and 1–15 April.
Each part is its own entry in **Run History**, one after another.
Every entry names its backfill period and part, for example "part 3 of 18".

A part counts as one run for your consumption once any of its accounts loads data.
A part that loads nothing, or is cancelled, does not count.
The form states the number of parts and runs before you start.
A period over 31 days asks you to confirm how many runs it costs before it starts.

A failed part never stops the rest of the backfill, so OWOX attempts the whole period.
The failed entry shows the last day it loaded, so you can backfill the gap later.
If a restart stops a part, OWOX resumes it, usually within a minute.
If OWOX cannot queue the next part, it queues it again within 15 minutes.

If the project becomes restricted, the backfill stops.
The last entry and the history strip name the parts that did not load.
OWOX does not resume the backfill when the restriction lifts, so start a new backfill for those days.

You can cancel a backfill at any time by cancelling its active run.
No further parts start, and the parts that already finished stay loaded.

A long backfill can take hours.
It uses source API quota and keeps one of the project's concurrent run slots.
OWOX does not start other runs of the same Data Mart, including scheduled runs, until the backfill finishes.

A node that has no date filter, such as a list of ads or campaigns, ignores the period and loads the whole catalog.
Its backfill is always one run, whatever period you pick; the form says so and asks for no confirmation.

A connector with no date fields has no period to pick.
Examples are Google Sheets and a custom connector with no **Time-series node** and no **Incremental** strategy.
Its backfill loads all data in one run, the same as an incremental load.
If the API of a custom connector filters by date, set the node's **Incremental** strategy and date parameters in the [Connector Builder](../../connectors/connector-builder.md), and publish the connector.
Then a backfill loads the period you pick, and incremental runs of that node also load by date.
A Data Mart pinned to an older [version](../../connectors/connector-builder.md#versions) keeps it until you change the version on its **Input Source** card.

If a deploy or restart interrupts a backfill, the automatic retry resumes it.
That retry starts from the day after the last one it fully loaded.
It does not reload the days it already imported.
Starting a backfill yourself always loads the whole period you choose.

## Step 6: Set Triggers (Optional but Recommended)

You can automate the connector by setting a trigger to run it on a schedule.

1. Go to the **Triggers** tab and click **+ Add Trigger**
2. Choose **Trigger Type**: `Connector Run`
3. Set schedule:
   - **Daily** → choose time & timezone
   - **Weekly** → select days of the week, time & timezone
   - **Monthly** → select dates, time & timezone
   - **Interval** → e.g., every 15 minutes

## What’s Next?

- Create reports using this Data Mart
- Add a destination (Google Sheets, Data Studio, etc.)
- Explore the data in the Output Schema tab
- Share it with business users so they can build reports

## Related Links

- [Schedule Connector to Run Automatically →](connector-triggers.md)
- [Adding a Report Destination →](../../destinations/manage-destinations.md)
- [Scheduling Reports Updates →](report-triggers.md)
- [Create SQL-Based Data Mart →](sql-data-mart.md)
- [Create Table-Based Data Mart →](table-data-mart.md)
- [Create View-Based Data Mart →](view-data-mart.md)
- [Create Pattern-Based Data Mart →](pattern-data-mart.md)
