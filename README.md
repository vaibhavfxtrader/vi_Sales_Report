# SALE OF VI

A tablet-friendly sales and client tracker that runs in a modern browser. It works offline after the app files are available on the device.

## Live app

Open [SALE OF VI](https://vaibhavfxtrader.github.io/vi_Sales_Report/) on your phone, tablet, or computer. You can add it to your device's home screen from the browser menu. The app stores sales data in that browser on that device; it does not sync data between devices.

## Run it

Keep `index.html`, `styles.css`, and `app.js` together in one folder, then open `index.html` in Chrome, Edge, or another modern browser. On a tablet, copy the folder to the device and open the page with a browser that permits local web pages. If the tablet browser blocks local pages, serve the folder from a trusted web host and open its HTTPS address.

## Use it

1. Choose the currency from the top bar.
2. Add clients, including any contact details you want to keep.
3. Record each sale with its date, description, amount, and amount received.
4. Open **Payments** to compare monthly sales, payments received, outstanding balance, and collection rate. Use **Record client collection** to enter one month-end amount for a client, even when it covers several sales. The amount defaults to the client's full outstanding balance, can be changed for a partial receipt, and is applied to the oldest outstanding sales first. It cannot exceed the client's total outstanding balance. The **Monthly collection** table groups receipts by payment month; select a client to see that client's totals.
5. Use **Download Excel-compatible report** to export a client statement with monthly totals and sale/payment details. The CSV file opens in Excel.
6. Choose a month and optional client filter under Reports. **Overall due** and the client breakdown carry unpaid balances forward from earlier months; the table separates previous due, selected-period due, and their overall total. The report lists payments by receipt date separately from sales dated in that month; **Download CSV report** exports the breakdown and totals too.
7. Use **Export all data** regularly to keep an external copy of your client, sales, and payment records.

Data is saved in browser storage on the device and browser where you use the app. It is not automatically synchronized or backed up. Export your data before changing or clearing the browser.
Payments recorded before the Payments section was added remain in sales totals; because their receipt dates were not stored, the history lists them as date unavailable.

## Android APK

The Android APK is built by the **Build Android APK** GitHub Actions workflow. Open the repository's Actions tab, select the latest successful run, and download the `MonthlySalesManager-Android-APK` artifact. Install the downloaded APK on Android; you may need to allow installs from your browser or file manager. This APK is for Android only, not iPhone or iPad.
