(function () {
  "use strict";

  var STORAGE_KEY = "monthly-sales-manager-v1";
  var state = loadState();
  var today = new Date();
  var currentMonth = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0");

  function loadState() {
    try {
      var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      var sales = Array.isArray(saved.sales) ? saved.sales : [];
      var payments = Array.isArray(saved.payments) ? saved.payments : sales.reduce(function (records, sale) {
        var amount = Number(sale.received) || 0;
        if (amount > 0) {
          records.push({
            id: "legacy-" + sale.id,
            saleId: sale.id,
            date: "",
            amount: amount,
            notes: "Previously recorded amount; receipt date unavailable",
            legacy: true,
            createdAt: 0
          });
        }
        return records;
      }, []);
      return {
        clients: Array.isArray(saved.clients) ? saved.clients : [],
        sales: sales,
        payments: payments
      };
    } catch (error) {
      console.error("Could not read saved sales data.", error);
      return { clients: [], sales: [], payments: [] };
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      document.getElementById("save-status").textContent = "Saved on this device";
    } catch (error) {
      document.getElementById("save-status").textContent = "Could not save data";
      console.error("Could not save sales data.", error);
      alert("Your changes could not be saved on this device. Please export your data and check available storage.");
    }
  }

  function money(value) {
    var currency = document.getElementById("currency-select").value;
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: currency }).format(Number(value) || 0);
    } catch (error) {
      return currency + " " + (Number(value) || 0).toFixed(2);
    }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function clientName(id) {
    var client = state.clients.find(function (item) { return item.id === id; });
    return client ? client.name : "Deleted client";
  }

  function paymentReceiptId(payment) {
    return payment.receiptId || payment.id;
  }

  function groupPayments(payments) {
    var groups = Object.create(null);
    payments.forEach(function (payment) {
      var id = paymentReceiptId(payment);
      if (!groups[id]) {
        groups[id] = { id: id, date: payment.date, amount: 0, notes: payment.notes || "", sales: [] };
      }
      var group = groups[id];
      group.amount += Number(payment.amount) || 0;
      var sale = state.sales.find(function (item) { return item.id === payment.saleId; });
      if (sale && !group.sales.some(function (item) { return item.id === sale.id; })) group.sales.push(sale);
    });
    return Object.keys(groups).map(function (id) { return groups[id]; })
      .sort(function (a, b) { return (b.date || "").localeCompare(a.date || ""); });
  }

  function paymentDescription(group) {
    if (group.sales.length === 1) return group.sales[0].description;
    if (group.sales.length > 1) return "Collection across " + group.sales.length + " sales";
    return "Client collection";
  }

  function statusLabel(status) {
    return status === "paid" ? "Paid" : status === "partial" ? "Partly paid" : "Unpaid";
  }

  function statusHtml(status) {
    return '<span class="status status-' + escapeHtml(status) + '">' + statusLabel(status) + "</span>";
  }

  function filteredSales(month, clientId) {
    return state.sales.filter(function (sale) {
      return (!month || sale.date.slice(0, 7) === month) && (!clientId || sale.clientId === clientId);
    }).sort(function (a, b) { return b.date.localeCompare(a.date) || b.createdAt - a.createdAt; });
  }

  function filteredPayments(month, clientId) {
    return state.payments.filter(function (payment) {
      var sale = state.sales.find(function (item) { return item.id === payment.saleId; });
      return (!month || (payment.date && payment.date.slice(0, 7) === month)) &&
        (!clientId || (sale && sale.clientId === clientId));
    }).sort(function (a, b) { return (b.date || "").localeCompare(a.date || "") || b.createdAt - a.createdAt; });
  }

  function total(sales, key) {
    return sales.reduce(function (sum, sale) { return sum + (Number(sale[key]) || 0); }, 0);
  }

  function outstanding(sales) {
    return sales.reduce(function (sum, sale) {
      return sum + Math.max(0, Number(sale.amount) - Number(sale.received));
    }, 0);
  }

  function salesBeforeMonth(month, clientId) {
    if (!month) return [];
    return state.sales.filter(function (sale) {
      return sale.date && sale.date.slice(0, 7) < month && (!clientId || sale.clientId === clientId);
    });
  }

  function salesThroughMonth(month, clientId) {
    return state.sales.filter(function (sale) {
      return (!month || (sale.date && sale.date.slice(0, 7) <= month)) &&
        (!clientId || sale.clientId === clientId);
    });
  }

  function clientBreakdownRows(month, clientId, periodSales) {
    var grouped = Object.create(null);
    function groupFor(id) {
      if (!grouped[id]) grouped[id] = { sales: [], previousSales: [] };
      return grouped[id];
    }
    periodSales.forEach(function (sale) { groupFor(sale.clientId).sales.push(sale); });
    salesBeforeMonth(month, clientId).forEach(function (sale) {
      if (outstanding([sale]) > 0) groupFor(sale.clientId).previousSales.push(sale);
    });
    return Object.keys(grouped).map(function (id) {
      var group = grouped[id];
      var previousDue = outstanding(group.previousSales);
      var periodDue = outstanding(group.sales);
      return {
        name: clientName(id),
        count: group.sales.length,
        amount: total(group.sales, "amount"),
        received: total(group.sales, "received"),
        previousDue: previousDue,
        periodDue: periodDue,
        overallDue: previousDue + periodDue
      };
    }).filter(function (row) {
      return row.count > 0 || row.previousDue > 0;
    }).sort(function (a, b) {
      return b.overallDue - a.overallDue || b.amount - a.amount;
    });
  }

  function showEmpty(id, visible) {
    document.getElementById(id).classList.toggle("visible", visible);
  }

  function fillClientSelect(select, includeAll) {
    var selected = select.value;
    select.innerHTML = includeAll ? '<option value="">All clients</option>' : '<option value="">Choose a client</option>';
    state.clients.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (client) {
      var option = document.createElement("option");
      option.value = client.id;
      option.textContent = client.name;
      select.appendChild(option);
    });
    if (state.clients.some(function (client) { return client.id === selected; })) select.value = selected;
  }

  function fillOutstandingSalesSelect(select) {
    var selected = select.value;
    select.innerHTML = '<option value="">Choose an outstanding sale</option>';
    state.sales.filter(function (sale) {
      return Number(sale.amount) > (Number(sale.received) || 0);
    }).sort(function (a, b) { return b.date.localeCompare(a.date); }).forEach(function (sale) {
      var option = document.createElement("option");
      option.value = sale.id;
      option.textContent = clientName(sale.clientId) + " — " + sale.description + " (" +
        money(Math.max(0, Number(sale.amount) - (Number(sale.received) || 0))) + " due)";
      select.appendChild(option);
    });
    if (state.sales.some(function (sale) { return sale.id === selected && Number(sale.amount) > (Number(sale.received) || 0); })) {
      select.value = selected;
    }
  }

  function updatePaymentAmountLimit() {
    var sale = state.sales.find(function (item) { return item.id === document.getElementById("payment-sale").value; });
    var input = document.getElementById("payment-amount");
    if (sale) {
      input.max = (Math.round((Number(sale.amount) - (Number(sale.received) || 0)) * 100) / 100).toFixed(2);
    } else {
      input.removeAttribute("max");
    }
  }

  function renderOverview() {
    var month = document.getElementById("overview-month").value;
    var sales = filteredSales(month, "");
    document.getElementById("overview-total").textContent = money(total(sales, "amount"));
    document.getElementById("overview-paid").textContent = money(total(sales, "received"));
    document.getElementById("overview-outstanding").textContent = money(outstanding(sales));
    document.getElementById("overview-count").textContent = sales.length + (sales.length === 1 ? " sale" : " sales");
    document.getElementById("overview-clients").textContent = state.clients.length;
    var recent = sales.slice(0, 6);
    document.getElementById("recent-sales").innerHTML = recent.map(function (sale) {
      return "<tr><td>" + escapeHtml(sale.date) + "</td><td>" + escapeHtml(clientName(sale.clientId)) + "</td><td>" +
        escapeHtml(sale.description) + "</td><td>" + statusHtml(sale.status) + '</td><td class="numeric">' + money(sale.amount) + "</td></tr>";
    }).join("");
    showEmpty("recent-empty", recent.length === 0);
  }

  function renderSales() {
    fillClientSelect(document.getElementById("sales-client-filter"), true);
    var sales = filteredSales(document.getElementById("sales-month").value, document.getElementById("sales-client-filter").value);
    document.getElementById("sales-table").innerHTML = sales.map(function (sale) {
      return "<tr><td>" + escapeHtml(sale.date) + "</td><td>" + escapeHtml(clientName(sale.clientId)) + "</td><td>" +
        escapeHtml(sale.description) + "</td><td>" + statusHtml(sale.status) + '</td><td class="numeric">' + money(sale.amount) +
        '</td><td><button class="row-action danger" data-delete-sale="' + escapeHtml(sale.id) + '" type="button">Delete</button></td></tr>';
    }).join("");
    showEmpty("sales-empty", sales.length === 0);
  }

  function renderPayments() {
    fillClientSelect(document.getElementById("payments-client-filter"), true);
    var month = document.getElementById("payments-month").value;
    var clientId = document.getElementById("payments-client-filter").value;
    var payments = filteredPayments(month, clientId);
    renderMonthlyCollections(clientId);
    var sales = filteredSales(month, clientId);
    var salesTotal = total(sales, "amount");
    var receivedAgainstSales = total(sales, "received");
    document.getElementById("payments-sales-total").textContent = money(salesTotal);
    document.getElementById("payments-total").textContent = money(payments.reduce(function (sum, payment) {
      return sum + (Number(payment.amount) || 0);
    }, 0));
    document.getElementById("payments-outstanding").textContent = money(outstanding(sales));
    document.getElementById("payments-collection-rate").textContent = salesTotal > 0
      ? (receivedAgainstSales / salesTotal * 100).toFixed(1) + "%"
      : "—";
    document.getElementById("payments-table").innerHTML = groupPayments(payments).map(function (group) {
      var clientId = group.sales.length ? group.sales[0].clientId : "";
      return "<tr><td>" + (group.date ? escapeHtml(group.date) : "Date not recorded") + "</td><td>" +
        escapeHtml(clientId ? clientName(clientId) : "Deleted client") + "</td><td>" +
        escapeHtml(paymentDescription(group)) + '</td><td class="numeric">' + money(group.amount) +
        "</td><td>" + escapeHtml(group.notes) + '</td><td><button class="row-action danger" data-delete-payment="' +
        escapeHtml(group.id) + '" type="button">Delete</button></td></tr>';
    }).join("");
    showEmpty("payments-empty", payments.length === 0);
  }

  function renderMonthlyCollections(clientId) {
    var payments = filteredPayments("", clientId);
    var collections = {};
    var collectionTotal = 0;
    payments.forEach(function (payment) {
      var month = payment.date && /^\d{4}-\d{2}/.test(payment.date) ? payment.date.slice(0, 7) : "";
      if (!collections[month]) collections[month] = { count: 0, amount: 0, receipts: Object.create(null) };
      var receiptId = paymentReceiptId(payment);
      if (!collections[month].receipts[receiptId]) {
        collections[month].receipts[receiptId] = true;
        collections[month].count += 1;
      }
      collections[month].amount += Number(payment.amount) || 0;
      collectionTotal += Number(payment.amount) || 0;
    });
    var months = Object.keys(collections).sort(function (a, b) {
      if (!a) return 1;
      if (!b) return -1;
      return b.localeCompare(a);
    });
    document.getElementById("monthly-collection-summary").textContent =
      "All receipts grouped by payment date" + (clientId ? " for " + clientName(clientId) : " for all clients") +
      ". Receipts without a date are listed separately.";
    document.getElementById("monthly-collection-total").textContent = money(collectionTotal);
    document.getElementById("monthly-collection-table").innerHTML = months.map(function (month) {
      var collection = collections[month];
      return "<tr><td>" + (month ? escapeHtml(month) : "Date not recorded") + "</td><td>" + collection.count +
        '</td><td class="numeric">' + money(collection.amount) + "</td></tr>";
    }).join("");
    showEmpty("monthly-collection-empty", months.length === 0);
  }

  function renderClients() {
    var query = document.getElementById("client-search").value.trim().toLowerCase();
    var clients = state.clients.filter(function (client) {
      return [client.name, client.phone, client.email].join(" ").toLowerCase().includes(query);
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    document.getElementById("client-list").innerHTML = clients.map(function (client) {
      var clientSales = state.sales.filter(function (sale) { return sale.clientId === client.id; });
      return '<article class="client-card"><h3>' + escapeHtml(client.name) + "</h3>" +
        (client.phone ? "<p>" + escapeHtml(client.phone) + "</p>" : "") +
        (client.email ? "<p>" + escapeHtml(client.email) + "</p>" : "") +
        (client.address ? "<p>" + escapeHtml(client.address) + "</p>" : "") +
        '<p class="client-total">' + clientSales.length + (clientSales.length === 1 ? " sale · " : " sales · ") + money(total(clientSales, "amount")) + "</p>" +
        '<div class="client-actions"><button class="row-action" data-edit-client="' + escapeHtml(client.id) + '" type="button">Edit details</button>' +
        '<button class="row-action danger" data-delete-client="' + escapeHtml(client.id) + '" type="button">Delete</button></div></article>';
    }).join("");
    showEmpty("clients-empty", clients.length === 0);
    fillClientSelect(document.getElementById("sale-client"), false);
  }

  function renderReport() {
    fillClientSelect(document.getElementById("report-client-filter"), true);
    var month = document.getElementById("report-month").value;
    var clientId = document.getElementById("report-client-filter").value;
    var sales = filteredSales(month, clientId);
    var payments = filteredPayments(month, clientId);
    var dueThroughMonth = salesThroughMonth(month, clientId);
    document.getElementById("report-total").textContent = money(total(sales, "amount"));
    document.getElementById("report-paid").textContent = money(total(sales, "received"));
    document.getElementById("report-outstanding").textContent = money(outstanding(dueThroughMonth));
    document.getElementById("report-outstanding-note").textContent = month
      ? "Previous months + selected month"
      : "Across all months";
    document.getElementById("report-count").textContent = sales.length;
    var periodName = month || "all months";
    var clientNameText = clientId ? " for " + clientName(clientId) : " for all clients";
    var paymentReceipts = groupPayments(payments);
    document.getElementById("report-payment-total").textContent = money(payments.reduce(function (sum, payment) {
      return sum + (Number(payment.amount) || 0);
    }, 0));
    document.getElementById("report-payment-summary").textContent = paymentReceipts.length + (paymentReceipts.length === 1 ? " payment received" : " payments received") +
      " in " + periodName + clientNameText;
    document.getElementById("report-payments-table").innerHTML = paymentReceipts.map(function (group) {
      var clientId = group.sales.length ? group.sales[0].clientId : "";
      return "<tr><td>" + (group.date ? escapeHtml(group.date) : "Date not recorded") + "</td><td>" +
        escapeHtml(clientId ? clientName(clientId) : "Deleted client") + "</td><td>" +
        escapeHtml(paymentDescription(group)) + '</td><td class="numeric">' + money(group.amount) +
        "</td><td>" + escapeHtml(group.notes) + "</td></tr>";
    }).join("");
    showEmpty("report-payments-empty", payments.length === 0);
    var rows = clientBreakdownRows(month, clientId, sales);
    document.getElementById("report-table").innerHTML = rows.map(function (row) {
      return "<tr><td>" + escapeHtml(row.name) + "</td><td>" + row.count + '</td><td class="numeric">' + money(row.amount) +
        '</td><td class="numeric">' + money(row.received) + '</td><td class="numeric">' + money(row.previousDue) +
        '</td><td class="numeric">' + money(row.periodDue) + '</td><td class="numeric">' + money(row.overallDue) + "</td></tr>";
    }).join("");
    showEmpty("report-empty", rows.length === 0);
  }

  function renderAll() {
    renderOverview();
    renderSales();
    renderPayments();
    renderClients();
    renderReport();
  }

  function openSaleDialog() {
    if (!state.clients.length) {
      alert("Add a client first, then you can record a sale.");
      openView("clients");
      openClientDialog();
      return;
    }
    document.getElementById("sale-form").reset();
    document.getElementById("sale-date").value = today.toISOString().slice(0, 10);
    document.getElementById("sale-received").value = "0.00";
    document.getElementById("sale-error").textContent = "";
    fillClientSelect(document.getElementById("sale-client"), false);
    document.getElementById("sale-dialog").showModal();
  }

  function openClientDialog(client) {
    document.getElementById("client-form").reset();
    document.getElementById("client-id").value = client ? client.id : "";
    document.getElementById("client-dialog-title").textContent = client ? "Edit client" : "Add a client";
    if (client) {
      document.getElementById("client-name").value = client.name || "";
      document.getElementById("client-phone").value = client.phone || "";
      document.getElementById("client-email").value = client.email || "";
      document.getElementById("client-address").value = client.address || "";
      document.getElementById("client-notes").value = client.notes || "";
    }
    document.getElementById("client-dialog").showModal();
  }

  function openPaymentDialog() {
    var select = document.getElementById("payment-sale");
    fillOutstandingSalesSelect(select);
    if (select.options.length === 1) {
      alert("There are no unpaid or partly paid sales to receive a payment for.");
      return;
    }
    document.getElementById("payment-form").reset();
    document.getElementById("payment-date").value = today.toISOString().slice(0, 10);
    document.getElementById("payment-error").textContent = "";
    fillOutstandingSalesSelect(select);
    updatePaymentAmountLimit();
    document.getElementById("payment-dialog").showModal();
  }

  function updateCollectionOutstanding() {
    var clientId = document.getElementById("collection-client").value;
    var amountInput = document.getElementById("collection-amount");
    var openSales = state.sales.filter(function (sale) {
      return sale.clientId === clientId && Math.round(Number(sale.amount) * 100) > Math.round((Number(sale.received) || 0) * 100);
    });
    var dueCents = openSales.reduce(function (sum, sale) {
      return sum + Math.max(0, Math.round(Number(sale.amount) * 100) - Math.round((Number(sale.received) || 0) * 100));
    }, 0);
    document.getElementById("collection-outstanding").textContent = clientId
      ? "Outstanding across " + openSales.length + (openSales.length === 1 ? " sale: " : " sales: ") + money(dueCents / 100) +
        ". The collection will be applied to the oldest outstanding sales first."
      : "Select a client to see their outstanding balance.";
    amountInput.value = dueCents > 0 ? (dueCents / 100).toFixed(2) : "";
    if (dueCents > 0) amountInput.max = (dueCents / 100).toFixed(2);
    else amountInput.removeAttribute("max");
  }

  function openClientCollectionDialog() {
    if (!state.clients.length) {
      alert("Add a client first, then you can record a collection.");
      openView("clients");
      openClientDialog();
      return;
    }
    document.getElementById("client-collection-form").reset();
    fillClientSelect(document.getElementById("collection-client"), false);
    document.getElementById("collection-date").value = today.toISOString().slice(0, 10);
    document.getElementById("collection-error").textContent = "";
    updateCollectionOutstanding();
    document.getElementById("client-collection-dialog").showModal();
  }

  function openView(name) {
    document.querySelectorAll(".tab").forEach(function (tab) { tab.classList.toggle("active", tab.dataset.view === name); });
    document.querySelectorAll(".view").forEach(function (view) { view.classList.toggle("active", view.id === name + "-view"); });
    if (name === "reports") renderReport();
    if (name === "payments") renderPayments();
  }

  function csvCell(value) {
    return '"' + String(value == null ? "" : value).replace(/"/g, '""') + '"';
  }

  function downloadCsv(filename, rows) {
    var csv = "\ufeff" + rows.map(function (row) { return row.map(csvCell).join(","); }).join("\r\n");
    if (window.AndroidSalesBridge && typeof window.AndroidSalesBridge.saveCsv === "function") {
      window.AndroidSalesBridge.saveCsv(filename, csv);
      return;
    }
    var url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function reportRows() {
    var month = document.getElementById("report-month").value;
    var clientId = document.getElementById("report-client-filter").value;
    var sales = filteredSales(month, clientId);
    var payments = filteredPayments(month, clientId);
    var rows = [["Date", "Client", "Description", "Status", "Sale amount", "Received", "Outstanding", "Notes"]];
    sales.forEach(function (sale) {
      rows.push([sale.date, clientName(sale.clientId), sale.description, statusLabel(sale.status), sale.amount, sale.received,
        Math.max(0, Number(sale.amount) - Number(sale.received)), sale.notes || ""]);
    });
    rows.push([], ["Payments received (" + (month || "all months") + ")"], ["Payment date", "Client", "Description", "Status", "Sale amount", "Amount received", "Current outstanding", "Notes"]);
    var paymentTotal = 0;
    groupPayments(payments).forEach(function (group) {
      var sale = group.sales[0];
      var currentOutstanding = group.sales.reduce(function (sum, item) {
        return sum + Math.max(0, Number(item.amount) - Number(item.received));
      }, 0);
      paymentTotal += group.amount;
      rows.push([group.date || "Date not recorded", sale ? clientName(sale.clientId) : "Deleted client",
        paymentDescription(group), "", "", group.amount,
        group.sales.length ? currentOutstanding : "", group.notes]);
    });
    rows.push(["", "", "", "", "", "Total payments received", paymentTotal, ""]);
    var dueThroughMonth = outstanding(salesThroughMonth(month, clientId));
    rows.push([], ["Client breakdown (" + (month || "all months") + ")"],
      ["Client", "Transactions in period", "Sales", "Received", "Previous due", "Period due", "Overall due"]);
    clientBreakdownRows(month, clientId, sales).forEach(function (row) {
      rows.push([row.name, row.count, row.amount, row.received, row.previousDue, row.periodDue, row.overallDue]);
    });
    rows.push(["", "", "", "", "", "Overall due through selected month", dueThroughMonth]);
    return rows;
  }

  function paymentReportRows() {
    var month = document.getElementById("payments-month").value;
    var clientId = document.getElementById("payments-client-filter").value;
    var sales = filteredSales(month, clientId);
    var payments = filteredPayments(month, clientId);
    var previousDue = outstanding(salesBeforeMonth(month, clientId));
    var overallDue = outstanding(salesThroughMonth(month, clientId));
    var salesTotal = total(sales, "amount");
    var receivedAgainstSales = total(sales, "received");
    var paymentTotal = payments.reduce(function (sum, payment) { return sum + (Number(payment.amount) || 0); }, 0);
    var rows = [
      ["SALE OF VI - Monthly client statement"],
      ["Client", clientId ? clientName(clientId) : "All clients"],
      ["Month", month || "All months"],
      [],
      ["Summary", "Amount"],
      ["Total sales (sale date in selected month)", salesTotal],
      ["Payments received (payment date in selected month)", paymentTotal],
      ["Previous months due", previousDue],
      ["Outstanding on selected-month sales", outstanding(sales)],
      ["Overall due through selected month", overallDue],
      ["Collection rate on selected-month sales", salesTotal > 0 ? (receivedAgainstSales / salesTotal * 100).toFixed(1) + "%" : "—"],
      [],
      ["Record type", "Date", "Client", "Description", "Sale amount", "Payment received", "Current outstanding", "Notes"]
    ];
    sales.forEach(function (sale) {
      rows.push(["Sale", sale.date, clientName(sale.clientId), sale.description, sale.amount, "",
        Math.max(0, Number(sale.amount) - Number(sale.received)), sale.notes || ""]);
    });
    groupPayments(payments).forEach(function (group) {
      var sale = group.sales[0];
      var currentOutstanding = group.sales.reduce(function (sum, item) {
        return sum + Math.max(0, Number(item.amount) - Number(item.received));
      }, 0);
      rows.push(["Payment", group.date || "Date not recorded", sale ? clientName(sale.clientId) : "Deleted client",
        paymentDescription(group), "", group.amount,
        group.sales.length ? currentOutstanding : "", group.notes]);
    });
    return rows;
  }

  document.querySelectorAll(".tab").forEach(function (tab) {
    tab.addEventListener("click", function () { openView(tab.dataset.view); });
  });
  document.querySelectorAll("[data-go]").forEach(function (button) {
    button.addEventListener("click", function () { openView(button.dataset.go); });
  });
  document.querySelectorAll("[data-open-sale]").forEach(function (button) {
    button.addEventListener("click", openSaleDialog);
  });
  document.querySelectorAll("[data-close-dialog]").forEach(function (button) {
    button.addEventListener("click", function () { button.closest("dialog").close(); });
  });
  document.getElementById("add-client").addEventListener("click", function () { openClientDialog(); });
  document.getElementById("add-payment").addEventListener("click", openPaymentDialog);
  document.getElementById("add-client-collection").addEventListener("click", openClientCollectionDialog);
  document.getElementById("overview-month").addEventListener("change", renderOverview);
  document.getElementById("sales-month").addEventListener("change", renderSales);
  document.getElementById("sales-client-filter").addEventListener("change", renderSales);
  document.getElementById("payments-month").addEventListener("change", renderPayments);
  document.getElementById("payments-client-filter").addEventListener("change", renderPayments);
  document.getElementById("report-month").addEventListener("change", renderReport);
  document.getElementById("report-client-filter").addEventListener("change", renderReport);
  document.getElementById("client-search").addEventListener("input", renderClients);
  document.getElementById("clear-sales-filters").addEventListener("click", function () {
    document.getElementById("sales-month").value = "";
    document.getElementById("sales-client-filter").value = "";
    renderSales();
  });
  document.getElementById("clear-payment-filters").addEventListener("click", function () {
    document.getElementById("payments-month").value = "";
    document.getElementById("payments-client-filter").value = "";
    renderPayments();
  });
  document.getElementById("sale-status").addEventListener("change", function (event) {
    var amount = Number(document.getElementById("sale-amount").value) || 0;
    if (event.target.value === "paid" && amount) document.getElementById("sale-received").value = amount.toFixed(2);
    if (event.target.value === "unpaid") document.getElementById("sale-received").value = "0.00";
  });
  document.getElementById("sale-amount").addEventListener("input", function () {
    if (document.getElementById("sale-status").value === "paid") document.getElementById("sale-received").value = (Number(this.value) || 0).toFixed(2);
  });
  document.getElementById("sale-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var amount = Number(document.getElementById("sale-amount").value);
    var received = Number(document.getElementById("sale-received").value);
    var error = document.getElementById("sale-error");
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(received) || received < 0 || received > amount) {
      error.textContent = "Enter a sale amount greater than zero and a received amount between zero and the sale amount.";
      return;
    }
    var status = received >= amount ? "paid" : received > 0 ? "partial" : "unpaid";
    var saleId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
    var sale = {
      id: saleId,
      clientId: document.getElementById("sale-client").value,
      date: document.getElementById("sale-date").value,
      amount: amount,
      received: received,
      status: status,
      description: document.getElementById("sale-description").value.trim(),
      notes: document.getElementById("sale-notes").value.trim(),
      createdAt: Date.now()
    };
    state.sales.push(sale);
    if (received > 0) {
      state.payments.push({
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(),
        saleId: saleId,
        date: sale.date,
        amount: received,
        notes: "",
        createdAt: Date.now()
      });
    }
    saveState();
    renderAll();
    document.getElementById("sale-dialog").close();
  });
  document.getElementById("payment-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var sale = state.sales.find(function (item) { return item.id === document.getElementById("payment-sale").value; });
    var amount = Number(document.getElementById("payment-amount").value);
    var amountCents = Math.round(amount * 100);
    var remainingCents = sale ? Math.max(0, Math.round((Number(sale.amount) - (Number(sale.received) || 0)) * 100)) : 0;
    var error = document.getElementById("payment-error");
    if (!sale || !Number.isFinite(amount) || amountCents <= 0 || amountCents > remainingCents) {
      error.textContent = "Choose an outstanding sale and enter an amount greater than zero that does not exceed its balance.";
      return;
    }
    amount = amountCents / 100;
    state.payments.push({
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(),
      saleId: sale.id,
      date: document.getElementById("payment-date").value,
      amount: amount,
      notes: document.getElementById("payment-notes").value.trim(),
      createdAt: Date.now()
    });
    sale.received = (Math.round((Number(sale.received) || 0) * 100) + amountCents) / 100;
    sale.status = Math.round(sale.received * 100) >= Math.round(Number(sale.amount) * 100) ? "paid" : "partial";
    saveState();
    renderAll();
    document.getElementById("payment-dialog").close();
  });
  document.getElementById("collection-client").addEventListener("change", updateCollectionOutstanding);
  document.getElementById("client-collection-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var clientId = document.getElementById("collection-client").value;
    var amount = Number(document.getElementById("collection-amount").value);
    var amountCents = Math.round(amount * 100);
    var date = document.getElementById("collection-date").value;
    var notes = document.getElementById("collection-notes").value.trim();
    var error = document.getElementById("collection-error");
    var openSales = state.sales.filter(function (sale) {
      return sale.clientId === clientId && Math.round(Number(sale.amount) * 100) > Math.round((Number(sale.received) || 0) * 100);
    }).sort(function (a, b) {
      return a.date.localeCompare(b.date) || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
    var dueCents = openSales.reduce(function (sum, sale) {
      return sum + Math.max(0, Math.round(Number(sale.amount) * 100) - Math.round((Number(sale.received) || 0) * 100));
    }, 0);
    if (!clientId || !date || !Number.isFinite(amount) || amountCents <= 0 || amountCents > dueCents) {
      error.textContent = "Choose a client and enter an amount greater than zero that does not exceed their total outstanding balance.";
      return;
    }

    var remainingCents = amountCents;
    var allocations = [];
    openSales.forEach(function (sale) {
      if (remainingCents <= 0) return;
      var saleDueCents = Math.max(0, Math.round(Number(sale.amount) * 100) - Math.round((Number(sale.received) || 0) * 100));
      var allocatedCents = Math.min(remainingCents, saleDueCents);
      if (allocatedCents > 0) allocations.push({ sale: sale, amountCents: allocatedCents });
      remainingCents -= allocatedCents;
    });
    if (remainingCents > 0) {
      error.textContent = "The collection could not be fully applied to the client's outstanding sales. Please review their balances and try again.";
      return;
    }

    var receiptId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
    allocations.forEach(function (allocation) {
      var sale = allocation.sale;
      var receivedCents = Math.round((Number(sale.received) || 0) * 100) + allocation.amountCents;
      state.payments.push({
        id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(),
        receiptId: receiptId,
        saleId: sale.id,
        date: date,
        amount: allocation.amountCents / 100,
        notes: notes,
        createdAt: Date.now()
      });
      sale.received = receivedCents / 100;
      sale.status = receivedCents >= Math.round(Number(sale.amount) * 100) ? "paid" : "partial";
    });
    saveState();
    renderAll();
    document.getElementById("client-collection-dialog").close();
  });
  document.getElementById("client-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var id = document.getElementById("client-id").value;
    var client = {
      id: id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
      name: document.getElementById("client-name").value.trim(),
      phone: document.getElementById("client-phone").value.trim(),
      email: document.getElementById("client-email").value.trim(),
      address: document.getElementById("client-address").value.trim(),
      notes: document.getElementById("client-notes").value.trim()
    };
    if (id) {
      state.clients = state.clients.map(function (item) { return item.id === id ? client : item; });
    } else {
      state.clients.push(client);
    }
    saveState();
    renderAll();
    document.getElementById("client-dialog").close();
  });
  document.addEventListener("click", function (event) {
    var deleteSale = event.target.closest("[data-delete-sale]");
    if (deleteSale && confirm("Delete this sale? This cannot be undone.")) {
      var saleId = deleteSale.dataset.deleteSale;
      state.sales = state.sales.filter(function (sale) { return sale.id !== saleId; });
      state.payments = state.payments.filter(function (payment) { return payment.saleId !== saleId; });
      saveState();
      renderAll();
      return;
    }
    var deletePayment = event.target.closest("[data-delete-payment]");
    if (deletePayment && confirm("Delete this payment record? The sale balance will be updated.")) {
      var receiptId = deletePayment.dataset.deletePayment;
      var deletedPayments = state.payments.filter(function (item) { return paymentReceiptId(item) === receiptId; });
      deletedPayments.forEach(function (payment) {
        var sale = state.sales.find(function (item) { return item.id === payment.saleId; });
        if (sale) {
          sale.received = Math.max(0, Math.round(((Number(sale.received) || 0) - (Number(payment.amount) || 0)) * 100) / 100);
          sale.status = sale.received >= Number(sale.amount) ? "paid" : sale.received > 0 ? "partial" : "unpaid";
        }
      });
      if (deletedPayments.length) {
        state.payments = state.payments.filter(function (item) { return paymentReceiptId(item) !== receiptId; });
        saveState();
        renderAll();
      }
      return;
    }
    var editClient = event.target.closest("[data-edit-client]");
    if (editClient) {
      openClientDialog(state.clients.find(function (client) { return client.id === editClient.dataset.editClient; }));
      return;
    }
    var deleteClient = event.target.closest("[data-delete-client]");
    if (deleteClient) {
      var client = state.clients.find(function (item) { return item.id === deleteClient.dataset.deleteClient; });
      var hasSales = state.sales.some(function (sale) { return sale.clientId === deleteClient.dataset.deleteClient; });
      var message = hasSales ? "This client has sales. Delete the client and all of their sales?" : "Delete this client?";
      if (client && confirm(message + " This cannot be undone.")) {
        var saleIds = state.sales.filter(function (sale) { return sale.clientId === client.id; }).map(function (sale) { return sale.id; });
        state.clients = state.clients.filter(function (item) { return item.id !== client.id; });
        if (hasSales) {
          state.sales = state.sales.filter(function (sale) { return sale.clientId !== client.id; });
          state.payments = state.payments.filter(function (payment) { return saleIds.indexOf(payment.saleId) === -1; });
        }
        saveState();
        renderAll();
      }
    }
  });
  document.getElementById("export-report").addEventListener("click", function () {
    var month = document.getElementById("report-month").value || "all-months";
    downloadCsv("sales-report-" + month + ".csv", reportRows());
  });
  document.getElementById("export-payments").addEventListener("click", function () {
    var month = document.getElementById("payments-month").value || "all-months";
    var clientId = document.getElementById("payments-client-filter").value;
    var client = state.clients.find(function (item) { return item.id === clientId; });
    var clientSlug = client ? client.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "client" : "all-clients";
    downloadCsv("sale-of-vi-monthly-statement-" + month + "-" + clientSlug + ".csv", paymentReportRows());
  });
  document.getElementById("payment-sale").addEventListener("change", updatePaymentAmountLimit);
  document.getElementById("export-all").addEventListener("click", function () {
    var rows = [["Record type", "ID", "Client", "Date", "Name or description", "Phone", "Email", "Address", "Status", "Amount", "Received", "Outstanding", "Notes"]];
    state.clients.forEach(function (client) {
      rows.push(["Client", client.id, client.name, "", "", client.phone, client.email, client.address, "", "", "", "", client.notes]);
    });
    state.sales.forEach(function (sale) {
      rows.push(["Sale", sale.id, clientName(sale.clientId), sale.date, sale.description, "", "", "", statusLabel(sale.status),
        sale.amount, sale.received, Math.max(0, Number(sale.amount) - Number(sale.received)), sale.notes || ""]);
    });
    groupPayments(state.payments).forEach(function (group) {
      var sale = group.sales[0];
      rows.push(["Payment", group.id, sale ? clientName(sale.clientId) : "Deleted client", group.date || "",
        paymentDescription(group), "", "", "", "", "", group.amount, "", group.notes]);
    });
    downloadCsv("sales-data-backup.csv", rows);
  });
  document.getElementById("currency-select").addEventListener("change", function () {
    localStorage.setItem("monthly-sales-currency", this.value);
    renderAll();
  });

  var savedCurrency = localStorage.getItem("monthly-sales-currency");
  if (savedCurrency && Array.from(document.getElementById("currency-select").options).some(function (option) { return option.value === savedCurrency; })) {
    document.getElementById("currency-select").value = savedCurrency;
  }
  ["overview-month", "sales-month", "payments-month", "report-month"].forEach(function (id) { document.getElementById(id).value = currentMonth; });
  renderAll();
}());
