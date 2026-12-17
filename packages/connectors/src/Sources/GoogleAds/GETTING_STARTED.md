# How to Import Data from the Google Ads Source

Before proceeding, please make sure that:

- You have chosen an authentication method: sign in with Google (OAuth button), or create the credentials described in [CREDENTIALS](CREDENTIALS.md).  
- You [have run **OWOX Data Marts**](https://docs.owox.com/docs/getting-started/quick-start/) and created at least one storage in the **Storages** section.

![Google Ads Storage](res/googleads_storage.png)

## Create the Data Mart

- Click **New Data Mart**.
- Enter a title and select the Storage.
- Click **Create Data Mart**.

![Google Ads New Data Mart](res/googleads_newdatamart.png)

## Set Up the Connector

1. Select **Connector** as the input source type.  
2. Click **Set up connector** and choose **Google Ads**.  

3. Select the Credential first. **Customer ID** then lists the customers that the Credential can reach, with managers last. Pick one or more clients. To use an ID that is not in the list, type it and choose `Use "<text>"`. An ID can hold dashes.
   > ⚠️ This is the ID of the account from which you want to retrieve data.

4. Enter your **Login Customer ID** if you access the selected customer through a Manager (MCC) account. When you pick a client of a manager, the form fills this field with that manager. Pick customers of one manager. The connector reads one Login Customer ID.
   > This is the ID of the Manager (MCC) account. Leave it empty when authenticating directly as the same account.

5. Fill in the required fields depending on your chosen authentication type.
(If you need help obtaining any of these values, please refer to the detailed instructions in the [CREDENTIALS](CREDENTIALS.md) guide.)

### For **OAuth2 Authentication** (with OAuth button)

If your OWOX Data Marts instance has OAuth pre-configured by an administrator, the **Google Ads** provider shows a **"Sign in with Google"** button. This is the recommended approach — it handles token exchange automatically.

1. In the **Credential** field, click **Sign in with Google** on the **Google Ads** tab. If Credentials already exist, open the field, click **+ Create new Credential**, keep **Google Ads** in the **Provider** field, and click **Sign in with Google**.
2. In the popup, select your Google account and grant access.
3. The following OAuth scopes are requested:
   - `https://www.googleapis.com/auth/adwords` — access to Google Ads data
   - `https://www.googleapis.com/auth/userinfo.email` — to display your connected email
4. After successful authorization, the Credential is saved and selected in the **Credential** field. To check the connection later, open it on the **Credentials** page: the button shows **"Connected as your-email\@example.com"**.
5. Fill in the remaining fields:
   - **Customer ID** – the ID of the **ad account** you want to retrieve data from. Pick it from the list after you select the Credential.
   - **Login Customer ID** – only if you access that account through a Manager (MCC) account.

> ℹ️ The Developer Token, Client ID, and Client Secret are managed by your instance administrator via environment variables and do not need to be entered manually.

![Google Ads Sign In with Google](res/googleads_signin.png)

### For **OAuth2 Authentication** (manual credentials)

If OAuth is not pre-configured, you can enter credentials manually:

- **Customer ID** – enter the ID of the **ad account** you want to retrieve data from.
  You can find it in the top-right corner when viewing the specific ad account in Google Ads.
- **Refresh Token** – paste the refresh token you generated using **OAuth Playground** in the Credentials guide.
- **Client ID** – enter the Client ID from the OAuth client you created in **Google Cloud Console → Google Auth Platform → Clients**.
- **Client Secret** – enter the Client Secret shown when creating your OAuth client, or use the value stored in the downloaded JSON.
- **Developer Token** – paste the Developer Token from your **Google Ads API Center** in your MCC account.

### For **Service Account Authentication**

- **Customer ID** – enter the ID of the **ad account** you want to retrieve data from.
  You can find it in the top-right corner when viewing the specific ad account in Google Ads.
- **Service Account Key** – paste the full JSON key file content you created in **Google Cloud Console → IAM & Admin → Service Accounts → Manage Keys**.
- **Developer Token** – paste the Developer Token from your **Google Ads API Center** in your MCC account.

Leave all other fields as default, then click **Next** to continue.  

![Google Ads Input Source Connector](res/googleads_connector.png)

![Google Ads Create Connector](res/googleads_createconnector.png)

![Google Ads Create Connector](res/googleads_oauthfields.png)

## Configure Data Import

1. Choose one of the available endpoints.
2. Select the required **fields**.
3. Specify the **dataset** where the data will be stored, or leave it as default.
4. Click **Save**, then **Publish & Run Data Mart**. Publishing starts the first import automatically.

> ⚠️ **Important Notice:**  
> If you select any **stats endpoint** (e.g., *Campaign Stats*, *Ad Group Stats*, *Keyword Stats*, etc.), the **Customer ID** must be an **ad account**, not your MCC. When you set a **Login Customer ID**, it must be **different** from the Customer ID; when querying the ad account directly, leave **Login Customer ID** empty.
> Stats data **cannot be retrieved from an MCC (manager) account** — you must specify an **ad account’s Customer ID** as the data source.  
> All **non-stats endpoints** allow data retrieval using an MCC Customer ID.

![Google Ads Publish Data Mart](res/googleads_publish.png)

### Resolve Short Links

Ads often point to short links. OWOX can follow each short link and store its target next to it:

- **Ad Group Ads Stats**: `ad_final_urls` resolves into `ad_final_urls_parsed`.
- **Criterion**: `final_urls` resolves into `final_urls_parsed`.

Keep the source field and its parsed field selected and enable **Process Short Links** under **Advanced** settings. OWOX selects `ad_final_urls` and `ad_final_urls_parsed` by default. A parsed field holds the address the short link service points to, and the original value for other links. OWOX does not request that address, so redirects on the landing site itself are not followed.

OWOX resolves links from known short link services, such as Bitly (`bit.ly`) and TinyURL (`tinyurl.com`). Links on other domains stay unchanged. Your administrator adds your own short link domains to the `CONNECTOR_SHORT_LINK_DOMAINS` environment variable. In OWOX Cloud, contact support to add a domain. See [Environment Variables](https://docs.owox.com/docs/getting-started/deployment-guide/environment-variables/#connectors).

OWOX sends one request per distinct link and remembers the answer for 30 days, including links that do not redirect. Later runs skip remembered links. If a Data Mart has more distinct links than the memory holds, OWOX requests the extra ones on each run.

**Criterion** rows get the parsed field on the next run, because every run re-imports them. For **Ad Group Ads Stats**, rows imported earlier keep their old values until you run a backfill.

## Run the Data Mart

**Publish & Run Data Mart** already started the first import. To import data again, you have two options:

Option 1: Import Current Day's Data

Choose **Manual run → Incremental load** to load data for the **current day**.

![Google Ads Manual Run](res/googleads_manualrun.png)

![Google Ads Current Day](res/googleads_currentday.png)

> ℹ️ If you click **Incremental load** again after a successful initial load,  
> the connector will import: **Current day's data**, plus **Additional days**, based on the value in the **Reimport Lookback Window** field.

![Google Ads Reimport Window](res/googleads_reimportwindow.png)

Option 2: Manual Backfill for Specific Date Range

Choose **Backfill (custom period)** to load historical data for a custom time range.

1. Select the **Start Date** and **End Date**  
2. Click the **Run** button

![Google Ads Date Range](res/googleads_daterange.png)

The process is complete when the **Run history** tab shows the message:  
**"Success"**  

![Google Ads Success](res/googleads_success.png)

## Access Your Data

The data will be written to the dataset specified earlier.

If you encounter any issues:

1. Check the Run history for specific error messages
2. Please [visit Q&A](https://github.com/OWOX/owox-data-marts/discussions/categories/q-a) first
3. If you want to report a bug, please [open an issue](https://github.com/OWOX/owox-data-marts/issues)
4. Join the [discussion forum](https://github.com/OWOX/owox-data-marts/discussions) to ask questions or propose improvements
