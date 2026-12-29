# How to Import Data from the Reddit Ads Source

Before you begin, please ensure that:

- You have chosen an authentication method in [CREDENTIALS](CREDENTIALS.md): sign in with Reddit (OAuth), or obtain all required credentials manually.  
- You have [set up **OWOX Data Marts**](https://docs.owox.com/docs/getting-started/quick-start/) and created at least one storage in the **Storages** section.  

![Reddit Ads Storage](res/reddit_storage.png)

## Create the Data Mart

- Click **New Data Mart**.
- Enter a title and select the Storage.
- Click **Create Data Mart**.

![Reddit Ads New Data Mart](res/reddit_newdatamart.png)

## Set Up the Connector

1. Select **Connector** as the input source type.
2. Click **Setup connector** and choose **Reddit Ads**.  
3. Fill in the required fields:
    - **Credential** – select the Credential you saved by following the [CREDENTIALS](CREDENTIALS.md) tutorial, or click **+ Create new Credential** and click **Continue with Reddit**.
    - **User Agent** – the field has the default value `web:owox-data-marts:1.0`. To replace it, type your own value, for example `web:owox-data-marts:1.0 (by /u/your_reddit_username)`.
    - **Account ID** – you can find this value on your [Reddit Ads Manager](https://ads.reddit.com/). After you select the Credential, the field lists the ad accounts of your Reddit businesses. Pick one or more, or type an ID and choose `Use "<text>"`.
    - Leave the other fields as default and proceed to the next step.

![Reddit Ads Input Source](res/reddit_connector.png)

![Reddit Ads Fill Data](res/reddit_fill_data.png)

![Reddit Ads Account ID](res/reddit_accountid.png)

## Configure Data Import

1. Choose one of the available **endpoints**.  
2. Select the required **fields**.  
3. Specify the **dataset** where the data will be stored (or leave the default).  
4. Click **Save**, then **Publish & Run Data Mart**. Publishing starts the first import automatically.

![Reddit Ads Publish Data Mart](res/reddit_publish.png)

### Resolve Short Links

Ads often point to short links. OWOX can follow each short link and store its target next to it:

- **Ads**: `click_url` resolves into `click_url_parsed`.

Keep the source field and its parsed field selected and enable **Process Short Links** under **Advanced** settings. OWOX selects `click_url` and `click_url_parsed` by default. A parsed field holds the address the short link service points to, and the original value for other links. OWOX does not request that address, so redirects on the landing site itself are not followed.

OWOX resolves links from known short link services, such as Bitly (`bit.ly`) and TinyURL (`tinyurl.com`). Links on other domains stay unchanged. Your administrator adds your own short link domains to the `CONNECTOR_SHORT_LINK_DOMAINS` environment variable. In OWOX Cloud, contact support to add a domain. See [Environment Variables](https://docs.owox.com/docs/getting-started/deployment-guide/environment-variables/#connectors).

OWOX sends one request per distinct link and remembers the answer for 30 days, including links that do not redirect. Later runs skip remembered links. If a Data Mart has more distinct links than the memory holds, OWOX requests the extra ones on each run.

OWOX re-imports **Ads** on every run, so existing rows get the parsed field on the next run.

## Run the Data Mart

**Publish & Run Data Mart** already started the first import. To import data again, you have two options:  

Option 1: Import Current Day's Data

Choose **Manual run → Incremental load** to load data for the **current day**.

![Reddit Ads Import New Data](res/reddit_incremental.png)

![Reddit Ads Incremental Load](res/reddit_currentday.png)

> ℹ️ If you click **Incremental load** again after a successful initial load,  
> the connector will import: **Current day's data**, plus **Additional days**, based on the value in the **Reimport Lookback Window** field.

![Reddit Ads Reimport](res/reddit_reimportwindow.png)

Option 2: Manual Backfill for Specific Date Range

Choose **Backfill (custom period)** to load historical data.  

1. Select the **Start Date** and **End Date**.
2. Click the **Run** button.

![Reddit Ads Backfill](res/reddit_daterange.png)

The process is complete when the **Run history** tab shows the message:  
**"Success"**  

![Reddit Ads Success](res/reddit_successrun.png)

## Access Your Data

Once the run is complete, the data will be written to the dataset you specified earlier.

![Reddit Ads Import Success](res/reddit_bq.png)

If you encounter any issues:

1. Check the Run history for specific error messages
2. Please [visit Q&A](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a) first
3. If you want to report a bug, please [open an issue](https://github.com/OWOX/owox-data-marts/issues)
4. Join the [discussion forum](https://github.com/OWOX/owox-data-marts/discussions) to ask questions or propose improvements
