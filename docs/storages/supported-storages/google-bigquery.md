# Google BigQuery

> Evaluating OWOX for BigQuery? [See what OWOX does on BigQuery](https://www.owox.com/data-storages/google-bigquery) or [book a demo](https://www.owox.com/book-a-call).

## 1. Go to the Storages Page

In the OWOX Data Marts web application, navigate to **Storages** from the main navigation pane and click **+ New Storage**.

## 2. Choose Storage Type

Click **Google BigQuery** to create a new **Storage** configuration.
> ☝️ Upon selecting the **+ New Storage** button and specifying the desired storage type, a Storage entry is created.
> You can create **Data Mart** entities and model a data structure for your project prior to configuring the **Storage**.  
> Note that **Data Mart** cannot be validated or published until the associated **Storage** is fully configured.

## 3. Add title

Give the storage configuration a clear **title**, eg `OWOX Data Marts – Your Name`.

## 4. Set General Settings and Connection Details

### Select a Credential

The **Credential** field comes before the connection fields. Select the Credential before you set the Project ID: the form uses it to list your projects.

The **Credential** field selects the key this Storage uses. The list shows the Credentials that fit BigQuery and that you can use. A new Storage selects the Credential that you chose last for a new BigQuery Storage in this browser. If there is none, it selects the only fitting Credential. If no Credential fits, the field shows the provider options in place, with the Google account first. Click **Add Credential** to save a key. If Credentials exist, click **+ Create new Credential** to add one without leaving the form. The new Credential is selected. See [Credentials](../../project/credentials.md).

OWOX Data Marts supports two kinds of BigQuery Credential:

#### Option A: Google Service Account (JSON Key)

To get the JSON key, you'll need to create or use an existing service account in Google Cloud.

> ✅ **Best Practice:** Always use a dedicated service account with least-privilege access for security and auditability.

##### How to obtain the service account key

- Go to the [Service Accounts page](https://console.cloud.google.com/iam-admin/serviceaccounts)
- Navigate to **IAM & Admin → Service Accounts**
- Create a new account or choose an existing one
- Assign the roles:
  - `BigQuery Data Editor`
  - `BigQuery Job User`
- Go to the **Keys** tab, click **Add key → Create new key**
- Choose **JSON**, click **Create**, and download the file
- In the Credential form, choose the **Google Service Account** provider, then copy the contents of the JSON file and paste it into the **Service account key (JSON)** field.
  Paste the whole file: if the text is not valid JSON or has no `client_email`, the field is
  highlighted with the reason when you click **Save**.

![BigQuery Service Account Setup](../../res/screens/Storage-4.png)

#### Option B: BigQuery Google account (OAuth)

In the Credential form, choose the **BigQuery Google account** provider and click **Connect with Google**. You will be redirected to Google's consent screen to grant BigQuery access, and the Google account is linked to the Credential. The option appears only when Google OAuth is set up in your deployment.

> **Note:** The authenticated Google account must have `BigQuery Data Editor` (`roles/bigquery.dataEditor`) and `BigQuery Job User` (`roles/bigquery.jobUser`) roles in the target project. Check or assign these roles in [IAM & Admin → IAM](https://console.cloud.google.com/iam-admin/iam). OAuth tokens are automatically refreshed. If your session expires or access is revoked, open the Credential and click its Google button, **Authenticated as** or **Connect with Google**; every Storage that uses it works again.

### Select the Project ID

After you select a Credential, the **Project ID** field lists the projects that this Credential can access. Each row shows the Project ID and, in parentheses, the project name when it differs.

- Click the field and pick a project. You can search by Project ID or by project name.
- If the list has one project, the form fills it in and shows **Only project available.**
- If a Service Account Credential lists no projects, or Google does not answer, the form fills in the `project_id` from the key and shows **From the Service Account key.**
- To use a project that is not in the list, type its Project ID and select **Use "your-project-id"**.
- To remove the Project ID, click **×** in the field.
- The form never replaces a Project ID that you typed or saved. If you select another Credential, the form clears a Project ID that it filled in and fills it in again for the new Credential.

If the list is empty, the form shows **This Credential has no access to any projects. Enter the Project ID.** If Google does not answer and no key project is available, it shows **Couldn't load projects. Enter the Project ID.** In both cases, enter the Project ID yourself:

- Go to the [Google Cloud Console](https://console.cloud.google.com/)
- Click the project selector dropdown at the top
- Find your project and copy the **Project ID** from the **ID** column

The Project ID is not the project name: it has 6–30 lowercase letters, digits, or hyphens,
starts with a letter, and does not end with a hyphen (for example, `my-project-123`).
If you enter the project name instead, **Save** highlights the **Project ID** field and
explains the expected format.

NOTE: BigQuery usage costs will be applied to this project.  

### Select location

When you set the Project ID, OWOX Data Marts counts the datasets of the project by location.
If 95% or more of the datasets are in one location, the form fills in **Location** with it and shows a hint, for example **19 of 20 datasets are in EU.**
The form does this only when the field is empty and the location is in the list.

If **Location** already has another value, the form keeps it. It shows a note, for example **19 of 20 datasets in this project are in EU.**, and a **Use EU** button. Click the button to take the suggested location. The note does not block **Save**.

The form suggests nothing in these cases:

- The project has no datasets.
- No location holds 95% of the datasets.
- The project has more than 2,000 datasets, or the count takes more than 30 seconds.

Then choose a data location from the dropdown menu. The multi-regions `US` and `EU` are at the top of the list.

![BigQuery Storage form: the Credential, then the Project ID picked from the list, then the Location filled in with its dataset count](../../res/screens/Storage-3.png)

### Enable BigQuery API

- Open the [BigQuery API Library page](https://console.cloud.google.com/apis/library/bigquery.googleapis.com)
- Ensure the correct Google Cloud project is selected
- If the API isn’t enabled, click **Enable**
- If already enabled, you’ll see the API dashboard

## 5. Finalize Setup

Review your entries and click **Save** to add the **Storage configuration**, or **Cancel** to exit without saving.
