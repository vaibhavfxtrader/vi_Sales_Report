# SALE OF VI

A tablet-friendly sales and client tracker that runs in a modern browser. It works offline after the app files are available on the device.

## Live app

Open [SALE OF VI](https://vaibhavfxtrader.github.io/vi_Sales_Report/) on your phone, tablet, or computer. You can add it to your device's home screen from the browser menu. The app stores sales data in that browser on that device; it does not sync data between devices.

## Shared access setup

The shared workspace uses Supabase Auth and a shared database. To configure a Supabase project for a deployment:

1. Run `supabase/schema.sql` in the Supabase SQL Editor.
2. In Authentication → URL Configuration, set the Site URL to the hosted app URL and allow that URL as a redirect.
3. Deploy the `create-user` Edge Function in `supabase/functions/create-user`. It handles host-authorized account creation and removal. Keep the Supabase service-role key in the function's server-side secrets only; never put it in `supabase-config.js`.
4. Invite the host's email from Authentication → Users. After accepting the invite, use **Set or reset password** on the website to choose a password. Promote the host once in SQL Editor with:

   ```sql
   update public.workspace_members
   set role = 'owner'
   where lower(email) = lower('host@example.com');
   ```

5. The host can sign in and create Viewer or Editor accounts from the website's **Access** tab. Viewers can read shared records; Editors can add and update them. Passwords cannot be retrieved after account creation; the host can send a reset email so a team member can choose a new password. The host can also remove a Viewer or Editor account, which deletes its login and revokes workspace access. Owner accounts cannot be removed from this screen.
6. On the host's phone, sign in and choose **Import this device's data** to seed an empty shared workspace. Only that browser's saved data is imported; data on other devices is not merged automatically.

The browser config contains only the Supabase project URL and publishable key. Row-level security protects shared records; never commit a service-role key or account password. Temporary passwords are visible only while the host is creating an account; share them securely.

## Run it

Keep `index.html`, `styles.css`, and `app.js` together in one folder, then open `index.html` in Chrome, Edge, or another modern browser. On a tablet, copy the folder to the device and open the page with a browser that permits local web pages. If the tablet browser blocks local pages, serve the folder from a trusted web host and open its HTTPS address.

## Use it

1. Choose the currency from the top bar.
2. Add clients, including any contact details you want to keep.
3. Record each sale with its date, slip number, description, amount, and amount received. In **Sales**, choose **Scan a sale slip** to take or upload a photo; on-device OCR can prefill the client, date, slip number, and total. Review the fields before saving. The first scan needs an internet connection to load the OCR engine, but the photo is processed on the device.
4. In **Overview**, select a month to see the sales total for each day, plus recent sales and monthly totals.
5. Open **Payments** to compare monthly sales, payments received, outstanding balance, and collection rate. Use **Record client collection** to enter one month-end amount for a client, even when it covers several sales. The amount defaults to the client's full outstanding balance, can be changed for a partial receipt, and is applied to the oldest outstanding sales first. It cannot exceed the client's total outstanding balance. The **Monthly collection** table groups receipts by payment month; select a client to see that client's totals.
6. Use **Download Excel-compatible report** to export a client statement with monthly totals and sale/payment details. The CSV file opens in Excel.
7. Choose a month and optional client filter under Reports. **Overall due** and the client breakdown carry unpaid balances forward from earlier months; the table separates previous due, selected-period due, and their overall total. The report lists payments by receipt date separately from sales dated in that month; **Download CSV report** exports the breakdown and totals too.
8. Use **Export all data** regularly to keep an external copy of your client, sales, and payment records.

Data is saved in browser storage on the device and browser where you use the app. It is not automatically synchronized or backed up. Export your data before changing or clearing the browser.
Payments recorded before the Payments section was added remain in sales totals; because their receipt dates were not stored, the history lists them as date unavailable.

## Android APK

The Android APK is built by the **Build Android APK** GitHub Actions workflow. Open the repository's Actions tab, select the latest successful run, and download the `MonthlySalesManager-Android-APK` artifact. Install the downloaded APK on Android; you may need to allow installs from your browser or file manager. This APK is for Android only, not iPhone or iPad.
