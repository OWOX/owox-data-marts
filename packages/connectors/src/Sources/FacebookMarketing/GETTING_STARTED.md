# Import Data from Facebook Ads

Use this guide to create a Facebook Ads Data Mart.

## Before You Start

Check these items before you create the Data Mart:

- You have set up [OWOX Data Marts](https://docs.owox.com/docs/getting-started/quick-start/).
- You have an [OWOX storage](https://docs.owox.com/docs/storages/manage-storages/#adding-a-new-storage), or you create one during setup.
- You can access the target ad account in [Meta Ads Manager](https://adsmanager.facebook.com/adsmanager/manage/accounts).
- You know the numeric [Facebook Account ID](#set-up-the-connector).
- You chose an authentication method in [Credentials](CREDENTIALS.md).

For a general connector walkthrough, see [Connector-based Data Mart](https://docs.owox.com/docs/getting-started/setup-guide/connector-data-mart/).

## Create the Data Mart

1. Click **New Data Mart**.
2. Enter a title.
3. Select a storage.
4. Click **Create Data Mart**.

If you have no storage yet, choose **Create new storage** in the **Storage** dropdown, then pick a storage type. You can add its settings later. The Data Mart cannot publish until the storage settings are valid.

![OWOX Data Mart creation screen with title and storage fields](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/2e1163df-bd1c-4825-4ce9-c6f66f11b500/public)

## Set Up the Connector

1. In **Input Source**, set **Definition Type** to **Connector**.
2. Choose **Facebook Ads**.
3. Choose your authentication method.

For OAuth, click **Continue with Facebook**, then sign in with a Facebook user who can access the ad account. In a Data Mart, the **Credential** field shows the button itself if no Credential fits yet; otherwise, open the field and click **+ Create new Credential** first. If the button does not appear, use the **Access Token** method.

For manual authentication, fill in these fields:

- **Access Token**: paste the token from [Credentials](CREDENTIALS.md).
- **App ID**: enter your Meta App ID.
- **App Secret**: enter your Meta App Secret.

Then fill in **Account IDs**. Use numeric ad account IDs only, without the `act_` prefix. You can find the ID in [Meta Ads Manager](https://adsmanager.facebook.com/adsmanager/manage/accounts) under **Account Overview**. To import from multiple accounts, separate IDs with commas or semicolons. The authorized Facebook user must access every listed account. After you select the Credential, **Account IDs** lists the ad accounts that this Credential can see. Pick one or more accounts from the list. To use an ID that is not in the list, type it and choose `Use "<text>"`.

![Facebook Ads connector setup screen with OAuth and manual authentication options](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/9336bfac-506a-4590-f0fa-4a3ca7d16300/public)

![Facebook Ads connector fields for access token, App ID, App Secret, and Account ID](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/06f507fa-8000-461e-51e0-0063179d2e00/public)

![Facebook Ads connector configuration screen after entering account credentials](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/788a7c18-78ed-48b6-39ba-7e57998df300/public)

## Configure Data Import

1. Choose an endpoint. Each Data Mart imports one endpoint, so create another Data Mart for each additional endpoint.
2. Select fields, or keep the defaults.
3. Enter the target dataset, or keep the default. The connector names each table after its endpoint, for example `facebook_ads_ad_account_insights`.
4. Click **Finish**.
5. Click **Publish & Run Data Mart**. The first run imports from the first day of the previous month and can take several minutes.

The connector writes its tables into your storage. The field label depends on your storage, such as **Dataset** for BigQuery or **Database** for Amazon Redshift. For your storage, see [Supported Storages](https://docs.owox.com/docs/storages/supported-storages/).

For spend, clicks, impressions, conversions, and ROAS, choose **Ad Account Insights**.

For endpoint details, see [Endpoints and Fields](ENDPOINTS_AND_FIELDS.md).

**Publish & Run Data Mart** stays inactive until your storage has valid settings. Open the storage, check its settings, then come back to this step. See [Storage Management](https://docs.owox.com/docs/storages/manage-storages/#adding-a-new-storage).

![Configure Data Import screen with Facebook Ads endpoint, fields, and dataset settings](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/5975a655-aeea-4ec6-d5f6-f74cb5db4500/public)

### Resolve Short Links

Facebook ads often point to short links. OWOX can follow each short link and store its target next to it:

- **Ad Account Insights by Link URL Asset**: `link_url_asset.website_url` resolves into `link_url_asset.parsed_url`.
- **Ad Creatives**: `object_url` resolves into `object_url_parsed`, and `link_url` into `link_url_parsed`.

Keep the source field and its parsed field selected and enable **Process Short Links** under **Advanced** settings. OWOX selects them by default. A parsed field holds the address the short link service points to, and the original value for other links. OWOX does not request that address, so redirects on the landing site itself are not followed.

OWOX resolves links from known short link services, such as Bitly (`bit.ly`) and TinyURL (`tinyurl.com`). Links on other domains stay unchanged. Your administrator adds your own short link domains to the `CONNECTOR_SHORT_LINK_DOMAINS` environment variable. In OWOX Cloud, contact support to add a domain. See [Environment Variables](https://docs.owox.com/docs/getting-started/deployment-guide/environment-variables/#connectors).

OWOX skips links with query parameters, such as `?utm_source=facebook`, because they already point to the landing page. OWOX follows HTTP redirects only, so a short link that opens an interstitial page stays unresolved.

OWOX sends one request per distinct link and remembers the answer for 30 days, including links that do not redirect. Later runs skip remembered links. If a Data Mart has more distinct links than the memory holds, OWOX requests the extra ones on each run.

**Ad Creatives** rows get the parsed field on the next run, because every run re-imports them. For **Ad Account Insights by Link URL Asset**, rows imported earlier keep their old values until you run a backfill.

### Split Conversions by Attribution Window

By default, each conversion in an insights table has one number, `value`. It follows the attribution setting of the ad set in Meta, so it can count conversions after a click and after a view together. To see them separately, list Meta attribution windows in **Action Attribution Windows** under **Advanced** settings, separated by commas:

```text
1d_click,7d_click,1d_view
```

Meta then adds a value for each listed window to the entries in `actions`, `action_values`, `conversions`, `conversion_values`, and the other action fields:

```json
[{ "action_type": "purchase", "value": "10", "1d_click": "6", "7d_click": "7", "1d_view": "3" }]
```

The setting applies to **Ad Account Insights**, every **Ad Account Insights by ...** endpoint, **Ad Insights by Ad Set**, and **Ad Insights by Campaign**. Leave it empty to import only `value`.

- **`value` stays the same.** It still follows the ad set's attribution setting and is not the sum of the listed windows.
- **Windows that split clicks from views.** Use `1d_click`, `7d_click`, `28d_click`, `1d_view`, and `1d_ev` (engaged view). Meta stopped returning data for `7d_view` and `28d_view` on January 12, 2026. For every window Meta accepts, see [Ad Account Insights](https://developers.facebook.com/docs/marketing-api/reference/ad-account/insights).
- **A missing window means zero.** An entry has a key only for the windows that have a value. Meta does not split some action types, such as `post_interaction_gross`, so they keep only `value`.
- **More windows, heavier requests.** Each window is one more value for Meta to compute. If Meta asks you to reduce the amount of data, list fewer windows or lower **API Page Limit**.
- **Earlier rows.** Rows imported before you set the windows keep only `value` until you run a backfill.

The connector does not add a column for each window. Read a window from the field in SQL. In BigQuery, each of these fields is a JSON array stored as text:

```sql
SELECT
  date_start,
  campaign_name,
  JSON_VALUE(conversion, '$.action_type') AS action_type,
  IFNULL(CAST(JSON_VALUE(conversion, '$."7d_click"') AS FLOAT64), 0) AS conversions_7d_click,
  IFNULL(CAST(JSON_VALUE(conversion, '$."1d_view"') AS FLOAT64), 0) AS conversions_1d_view
FROM `your_dataset.facebook_ads_ad_account_insights`,
  UNNEST(JSON_QUERY_ARRAY(conversions)) AS conversion
```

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

The first incremental run imports data from the first day of the previous month through today. Each successful incremental run saves the last requested date. Later runs start from that date minus **Reimport Lookback Window**. This lookback refreshes recently changed Facebook Ads metrics.

![Manual run menu showing the Incremental load option](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/e7e0db3e-5088-4372-515c-ae22e961a200/public)

![Incremental load confirmation dialog for importing the current day's data](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/17cb8336-c759-4d38-aa90-a3c80c2dab00/public)

![Reimport Lookback Window setting for additional days in incremental loads](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/1e87e59d-19b7-48e9-2a22-e29147d8b500/public)

### Backfill

Choose **Backfill (custom period)** to import a specific date range.

1. Select **Start Date**.
2. Select **End Date**.
3. Click **Run**.

The import includes both the start date and the end date. The form shows how many days your period covers. A period longer than 31 days loads automatically in consecutive parts, one calendar month per run. A part counts as one run once any of its accounts loads data.

Both dates are required. The date picker does not offer future dates. The **End Date** must be on or after the **Start Date**.

![Backfill dialog with Start Date, End Date, and Run button](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/b8a71ff2-60a1-4b8e-135b-4bf8b30d4600/public)

## Check the Result

Open **Run history**. The run has finished when the status shows **Success**.

![Run history tab showing a successful Facebook Ads import](https://imagedelivery.net/zKr-4bdC5CBGL2DuuEmvYw/da9ea591-9924-4465-091b-90a65c827800/public)

You can query the imported tables in the dataset you selected. You can also send the data to a destination. See [Destination Management](https://docs.owox.com/docs/destinations/manage-destinations/) and [Google Sheets](https://docs.owox.com/docs/destinations/supported-destinations/google-sheets/).

## Troubleshooting

If a run fails, open **Run history**. Then match the Meta error with [Troubleshooting](TROUBLESHOOTING.md).

For credential setup errors, see [Credentials](CREDENTIALS.md#troubleshooting-credential-setup).

## Support

1. Check **Run history** for the exact error.
2. Search [Q&A](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a).
3. Open an [issue](https://github.com/OWOX/owox-data-marts/issues) to report a bug.
4. Join the [discussion forum](https://github.com/OWOX/owox-data-marts/discussions).
