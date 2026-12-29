# Import Data from TikTok Ads

Use this guide to create a TikTok Ads Data Mart.

## Before You Start

Check these items before you create the Data Mart:

- You have set up [OWOX Data Marts](https://docs.owox.com/docs/getting-started/quick-start/).
- You have an [OWOX storage](https://docs.owox.com/docs/storages/manage-storages/#adding-a-new-storage), or you create one during setup.
- You can access the target advertiser account in [TikTok Ads Manager](https://ads.tiktok.com/).
- You know your numeric [Advertiser IDs](#set-up-the-connector).
- You chose an authentication method in [Credentials](CREDENTIALS.md).

For a general connector walkthrough, see [Connector-based Data Mart](https://docs.owox.com/docs/getting-started/setup-guide/connector-data-mart/).

## Create the Data Mart

1. Click **New Data Mart**.
2. Enter a title.
3. Select a storage.
4. Click **Create Data Mart**.

If you have no storage yet, choose **Create new storage** in the **Storage** dropdown, then pick a storage type. You can add its settings later. The Data Mart cannot publish until the storage settings are valid.

![Create Data Mart dialog with the title, storage, and Create Data Mart button](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/fcadd80a-5adf-4396-0036-3ff423186100/public)

## Set Up the Connector

1. In **Input Source**, set **Definition Type** to **Connector**.
2. Click **Set up connector** and choose **TikTok Ads**.
3. Choose your authentication method.

![Definition Type dropdown with the Connector option selected](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/740574ba-3e2e-49f7-9ee9-41c1d7075700/public)

For OAuth, click **Continue with TikTok**, then sign in with a TikTok user who can access the
advertiser account. In a Data Mart, the **Credential** field shows the button itself if no Credential fits yet; otherwise, open the field and click **+ Create new Credential** first.
If the button does not appear, use the **Access Token** method.

![Set Up Connector panel comparing the Continue with TikTok button and the manual Access Token fields](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/6f78606d-2ba8-49c2-a70f-21c21c64eb00/public)

For manual authentication, fill in these fields:

- **Access Token**: paste the token from [Credentials](CREDENTIALS.md).
- **App ID**: enter your TikTok App ID.
- **App Secret**: enter your TikTok App Secret.

Find the App ID and App Secret in **My Apps → App Detail → Basic Information**.

In both methods, fill in **Advertiser IDs**. Use numeric IDs only. To import from several advertisers, separate the IDs with commas or semicolons. You receive these IDs with the access token. You can also find
them in [TikTok Ads Manager](https://ads.tiktok.com/). The authorized TikTok user must access every listed advertiser. After you select the Credential, the field lists the advertisers that the authorized TikTok user can reach. Pick one or more, or type an ID and choose `Use "<text>"`.

![TikTok Ads connector fields for access token, App ID, App Secret, and Advertiser IDs](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/1e0af015-839d-4600-fceb-c94095e58f00/public)

### Choose Data Level Before Fields

**Data Level** sets the reporting grain for `ad_insights` and `ad_insights_by_country`. Pick
the level you report at; finer levels create more rows. Choose it before you select fields. The
field selector pins the matching unique-key fields, so rows merge correctly.

| Data Level | Use it for | Pinned fields |
| --- | --- | --- |
| `AUCTION_AD` (default) | Daily metrics per ad. | `ad_id`, `stat_time_day`, `advertiser_id` |
| `AUCTION_ADGROUP` | Daily metrics per ad group. | `adgroup_id`, `stat_time_day`, `advertiser_id` |
| `AUCTION_CAMPAIGN` | Daily metrics per campaign. | `campaign_id`, `stat_time_day`, `advertiser_id` |
| `AUCTION_ADVERTISER` | Advertiser-level daily totals. | `stat_time_day`, `advertiser_id` |

![Data Level dropdown open with the four reporting grains and AUCTION_AD selected](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/815bd5c5-f787-47b5-d0a6-d9ee54045f00/public)

`ad_insights_by_country` uses the same grain and adds `country_code` to the pinned fields.

`advertiser_id` is always pinned. **Advertiser IDs** can list several advertisers that write
into one destination table. At `AUCTION_ADVERTISER` no other field tells their rows apart.

Add any metrics you need. The field selector locks the pinned fields, so you cannot clear them.

> ⚠️ Do not change **Data Level** after a run has loaded data into a table. New rows would
> merge on a different key structure. Use a new Data Mart or a new destination table instead.

## Configure Data Import

1. Choose an endpoint. Each Data Mart imports one endpoint, so create another Data Mart for each additional endpoint.
2. Select fields, or keep the defaults.
3. Enter the target dataset, or keep the default. The connector names each table after its endpoint, for example `tiktok_ads_ad_insights`.
4. Click **Finish**.
5. Click **Publish & Run Data Mart**. The first run imports from the first day of the previous month and can take several minutes.

The connector writes its tables into your storage. The field label depends on your storage, such
as **Dataset** for BigQuery or **Database** for Amazon Redshift. For your storage, see
[Supported Storages](https://docs.owox.com/docs/storages/supported-storages/).

For spend, impressions, clicks, and conversions, choose **Ad Performance** (`ad_insights`). Use
**Ad Performance by Country** (`ad_insights_by_country`) when you also need a country breakdown.

For endpoint details, see [Endpoints and Fields](ENDPOINTS_AND_FIELDS.md).

**Publish & Run Data Mart** stays inactive until your storage has valid settings. Open the
storage, check its settings, then come back to this step. See [Storage Management](https://docs.owox.com/docs/storages/manage-storages/#adding-a-new-storage).

![TikTok Ads Data Mart with the Publish & Run Data Mart button highlighted](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/e0a5b161-c80b-434b-ae8f-e2304e6be400/public)

## Advanced Settings

Open **Advanced settings** to reach these options. The defaults suit most imports.

| Setting | Default | What it does |
| --- | --- | --- |
| **Reimport Lookback Window** | `2` | Days to re-request before the last imported date. Refreshes metrics that TikTok updated later. |
| **Include Deleted** | Off | Imports deleted campaigns, ad groups, and ads. It does not affect the advertiser, performance, or audience endpoints. |
| **Sandbox Mode** | Off | Sends requests to TikTok's test environment. Use it only to test an integration. |
| **Process Short Links** | On | Resolves short links in `landing_page_url` and `landing_page_urls` into their `_parsed` fields. See [Resolve Short Links](#resolve-short-links). |
| **Create Empty Tables** | On | Creates the destination table with every selected column, even when TikTok returns no rows. |
| **Max Fetch Retries** | `3` | Total attempts for a failed request, including the first one. See [Retries](TROUBLESHOOTING.md#retries). |
| **Initial Retry Delay (ms)** | `5000` | Wait before the first retry, in milliseconds. Each retry doubles the wait. |

> Keep **Create Empty Tables** on. When you turn it off and TikTok returns no rows, the connector
> creates no table. Later runs then fail with `Not found: Table`. See [Troubleshooting](TROUBLESHOOTING.md#destination-table-errors).

**Reimport Lookback Window** decides how far back each run re-requests data. For conversion
metrics, set it at least as long as your campaigns' attribution window. Impressions, clicks,
and spend settle within a day or two.

**Sandbox Mode** restricts what you can import. TikTok supplies mock reporting data for
2020-12-08 through 2020-12-19 only. It does not support `AUCTION_ADVERTISER`, the `advertiser`
endpoint, or the `audiences` endpoint. See [Troubleshooting](TROUBLESHOOTING.md#sandbox-mode-limits).

### Resolve Short Links

Ads often point to short links. OWOX can follow each short link and store its target next to it:

- **Ads**: `landing_page_url` resolves into `landing_page_url_parsed`, and `landing_page_urls` into `landing_page_urls_parsed`.

Keep the source field and its parsed field selected and keep **Process Short Links** on. OWOX selects `landing_page_url` and `landing_page_url_parsed` by default. A parsed field holds the address the short link service points to, and the original value for other links. OWOX does not request that address, so redirects on the landing site itself are not followed.

OWOX resolves links from known short link services, such as Bitly (`bit.ly`) and TinyURL (`tinyurl.com`). Links on other domains stay unchanged. Your administrator adds your own short link domains to the `CONNECTOR_SHORT_LINK_DOMAINS` environment variable. In OWOX Cloud, contact support to add a domain. See [Environment Variables](https://docs.owox.com/docs/getting-started/deployment-guide/environment-variables/#connectors).

OWOX sends one request per distinct link and remembers the answer for 30 days, including links that do not redirect. Later runs skip remembered links. If a Data Mart has more distinct links than the memory holds, OWOX requests the extra ones on each run.

OWOX re-imports **Ads** on every run, so existing rows get the parsed field on the next run.

## Start a Manual Run

**Publish & Run Data Mart** already started the first import. Without a trigger, the Data Mart does not run again. To import again, click **Manual Run** and choose a run type, or set a trigger. See [schedule connector runs](https://docs.owox.com/docs/getting-started/setup-guide/connector-triggers/).

### Schedule Automatic Runs

1. Open the **Triggers** tab of your Data Mart.
2. Click **+ Add Trigger**.
3. Set **Trigger Type** to `Connector Run`.
4. Choose a schedule: **Daily**, **Weekly**, **Monthly**, or **Interval**.
5. Click **Save**.

### Incremental Load

Choose **Manual run → Incremental load**.

The first incremental run imports data from the first day of the previous month through today.

![TikTok Ads Data Mart page with the Manual Run button highlighted](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/64ea3679-8033-4786-b8fa-b85100f94100/public)

![Manual Run dialog with Incremental load selected and the Run button highlighted](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/97a8b0f5-e01f-4b3b-24ee-5f159c2b3e00/public)

Each successful run saves the last requested date. Later runs start from that date minus
**Reimport Lookback Window**. The default window is two days. This lookback refreshes TikTok
metrics that changed after the first import.

![TikTok Ads Data Mart page with the Edit config link highlighted](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/f0a2ac6b-8ba3-4589-5dfe-79b93f5ec300/public)

![Edit Connector panel with the Reimport Lookback Window field highlighted in Advanced settings](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/8464b564-0e91-44b6-2fa0-47aae9864400/public)

### Backfill

Choose **Backfill (custom period)** to import a specific date range.

1. Select **Start Date**.
2. Select **End Date**.
3. Click **Run**.

The import includes both the start date and the end date. The form shows how many days your
period covers. A period longer than 31 days loads automatically in
consecutive parts, one calendar month per run. A part counts as one run once any of its accounts loads data.

Both dates are required. The date picker does not offer future dates. The **End Date** must be
on or after the **Start Date**.

![Manual Run dialog with Backfill selected, a 31-day date range, and the day-count notice](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/d7e4cc52-53a5-4634-45ef-87a94d2b3100/public)

## Check the Result

Open **Run history**. The run has finished when the status shows **Success**.

A run can finish with warnings. It skips advertisers it cannot reach and keeps every row it
fetched. See [Warnings and Errors](TROUBLESHOOTING.md#warnings-and-errors).

![Run history tab showing a successful TikTok Ads import](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/e5b8f672-074e-49b4-077f-d8665a6eb700/public)

You can query the imported tables in the dataset you selected. You can also send the data to a
destination. See [Destination Management](https://docs.owox.com/docs/destinations/manage-destinations/) and [Google Sheets](https://docs.owox.com/docs/destinations/supported-destinations/google-sheets/).

## Troubleshooting

If a run fails, open **Run history**. Then match the error with [Troubleshooting](TROUBLESHOOTING.md).

For credential setup errors, see [Credentials](CREDENTIALS.md#troubleshooting-credential-setup).

## Support

1. Check **Run history** for the exact error.
2. Search [Q&A](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a).
3. Open an [issue](https://github.com/OWOX/owox-data-marts/issues) to report a bug.
4. Join the [discussion forum](https://github.com/OWOX/owox-data-marts/discussions).
