(function () {
  "use strict";

  var STORAGE_KEY = "monthly-sales-manager-v1";
  var state = loadState();
  var tesseractLoadPromise = null;
  var initialLocalState = cloneAppData(state);
  var pendingScanClientName = "";
  var sharedConfig = window.SALES_APP_CONFIG || {};
  var sharedMode = Boolean(sharedConfig.supabaseUrl && sharedConfig.supabasePublishableKey);
  var supabaseClient = null;
  var currentUser = null;
  var workspaceRole = "local";
  var workspaceRevision = 0;
  var cloudHydrated = false;
  var pendingWrites = 0;
  var migrationCandidate = null;
  var passwordRecoveryPending = false;
  var lastSyncedState = cloneAppData(state);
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

  function cloneAppData(data) {
    return JSON.parse(JSON.stringify(data));
  }

  function normalizeAppData(data) {
    return {
      clients: Array.isArray(data && data.clients) ? data.clients : [],
      sales: Array.isArray(data && data.sales) ? data.sales : [],
      payments: Array.isArray(data && data.payments) ? data.payments : []
    };
  }

  function hasRecords(data) {
    return data.clients.length > 0 || data.sales.length > 0 || data.payments.length > 0;
  }

  function canEditData() {
    return !sharedMode || workspaceRole === "owner" || workspaceRole === "editor";
  }

  function requireEditAccess() {
    if (canEditData()) return true;
    alert("This account is view-only. Ask the host for editor access.");
    return false;
  }

  function setEditingEnabled(enabled) {
    var selectors = [
      ".editor-only",
      "#sale-form button[type='submit']",
      "#payment-form button[type='submit']",
      "#client-collection-form button[type='submit']",
      "#client-form button[type='submit']",
      "#create-user-form button[type='submit']"
    ];
    document.querySelectorAll(selectors.join(",")).forEach(function (button) {
      button.disabled = !enabled || !canEditData();
    });
  }

  function setSaveStatus(message) {
    document.getElementById("save-status").textContent = message;
  }

  function saveState() {
    try {
      if (!sharedMode) localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (sharedMode && (!currentUser || !cloudHydrated)) {
        setSaveStatus("Sign in to save shared changes");
        return;
      }
      if (!sharedMode) {
        setSaveStatus("Saved on this device");
        return;
      }
    } catch (error) {
      setSaveStatus("Could not save data");
      console.error("Could not save sales data.", error);
      alert("Your changes could not be saved on this device. Please export your data and check available storage.");
      return;
    }
    if (!canEditData()) {
      setSaveStatus("View only");
      return;
    }
    if (pendingWrites > 0) {
      state = cloneAppData(lastSyncedState);
      renderAll();
      setSaveStatus("Wait for the current save to finish");
      alert("A shared save is already in progress. Please wait before making another change.");
      return;
    }
    var snapshot = cloneAppData(state);
    var expectedRevision = workspaceRevision;
    pendingWrites += 1;
    setEditingEnabled(false);
    setSaveStatus("Saving to shared workspace…");
    supabaseClient.from("shared_workspace").update({
      payload: snapshot,
      revision: expectedRevision + 1,
      updated_at: new Date().toISOString(),
      updated_by: currentUser.id
    }).eq("id", 1).eq("revision", expectedRevision).select("revision").maybeSingle().then(function (result) {
      pendingWrites -= 1;
      if (result.error) throw result.error;
      if (!result.data) throw new Error("Another user updated the shared data first.");
      workspaceRevision = Number(result.data.revision);
      lastSyncedState = cloneAppData(snapshot);
      setEditingEnabled(true);
      setSaveStatus("Saved to shared workspace");
    }).catch(function (error) {
      pendingWrites = 0;
      setEditingEnabled(true);
      console.error("Could not save the shared workspace.", error);
      setSaveStatus("Shared save failed");
      readSharedWorkspace().then(function (row) {
        applySharedWorkspace(row);
        alert("Your change was not saved to the shared workspace. The latest shared data has been loaded; please review it and try again.");
      }).catch(function (refreshError) {
        console.error("Could not reload the shared workspace.", refreshError);
        alert("Your change was not saved, and the latest shared data could not be loaded. Check your connection before trying again.");
      });
    });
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

  function normalizeClientName(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  function findScannedClient(name) {
    var normalized = normalizeClientName(name);
    if (!normalized) return null;
    var exactMatches = state.clients.filter(function (client) {
      return normalizeClientName(client.name) === normalized;
    });
    if (exactMatches.length === 1) return exactMatches[0];
    if (exactMatches.length > 1 || normalized.length < 4) return null;
    var partialMatches = state.clients.filter(function (client) {
      var candidate = normalizeClientName(client.name);
      return candidate.indexOf(normalized) === 0 || normalized.indexOf(candidate) === 0;
    });
    return partialMatches.length === 1 ? partialMatches[0] : null;
  }

  function scannedDateToIso(year, month, day) {
    year = Number(year);
    month = Number(month);
    day = Number(day);
    if (year < 100) year += 2000;
    var date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
    return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  }

  function cleanScannedClientName(text) {
    return String(text || "")
      .replace(/\bclient\s*name\b.*$/i, "")
      .replace(/[.·_]{2,}/g, " ")
      .replace(/^[\s.:=_-]+|[\s.:=_-]+$/g, "")
      .replace(/[^A-Za-z0-9 &'’-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function parseAmountFromSlipLine(line) {
    var matches = String(line).match(/\d[\d,]*(?:\.\d{1,2})?/g);
    if (!matches) return 0;
    return matches.reduce(function (best, candidate) {
      var value = Number(candidate.replace(/,/g, ""));
      return Number.isFinite(value) && value > best ? value : best;
    }, 0);
  }

  function parseScannedSaleSlip(text) {
    var normalizedText = String(text || "").replace(/\r/g, "\n");
    var slipMatch = normalizedText.match(/(?:slip\s*(?:no\.?|number)|\bno\.?)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]{0,19})/i);
    var slipNumber = slipMatch ? slipMatch[1].replace(/[./-]+$/, "") : "";
    if (/^(FROM|TO|DATE|TOTAL|SLIP|NO)$/i.test(slipNumber)) slipNumber = "";

    var dateMatch = normalizedText.match(/\b(20\d{2})[\/.-](\d{1,2})[\/.-](\d{1,2})\b/) ||
      normalizedText.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})\b/);
    var date = "";
    if (dateMatch) {
      date = dateMatch[0].match(/^20\d{2}/)
        ? scannedDateToIso(dateMatch[1], dateMatch[2], dateMatch[3])
        : scannedDateToIso(dateMatch[3], dateMatch[2], dateMatch[1]);
    }

    var clientMatch = normalizedText.match(/\bfrom\s*\/?\s*to\b\s*[:.-]*[ \t]*([^\n]*)/i);
    var clientNameFromSlip = cleanScannedClientName(clientMatch ? clientMatch[1] : "");
    if (/^client\b/i.test(clientNameFromSlip) || clientNameFromSlip.length < 3) {
      var clientLine = normalizedText.split("\n").find(function (line) { return /\bclient\s*name\b/i.test(line); });
      clientNameFromSlip = cleanScannedClientName(clientLine || "");
    }
    if (clientNameFromSlip.replace(/[^A-Za-z0-9]/g, "").length < 3) clientNameFromSlip = "";

    var amountLine = normalizedText.match(/\btotal\b[^\d\n]{0,40}([\d][\d,]*(?:\.\d{1,2})?)/i);
    var amount = amountLine ? Number(amountLine[1].replace(/,/g, "")) : 0;
    if (!(amount > 0)) {
      normalizedText.split("\n").forEach(function (line) {
        if (amount > 0 || !/\btotal\b/i.test(line)) return;
        var lineAmount = parseAmountFromSlipLine(line);
        if (lineAmount > 0) amount = lineAmount;
      });
    }

    return {
      slipNumber: slipNumber,
      date: date,
      clientName: clientNameFromSlip,
      amount: Number.isFinite(amount) && amount > 0 ? amount : 0
    };
  }

  function getSaleSlipRegions(file) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      var imageUrl = URL.createObjectURL(file);
      image.onload = function () {
        URL.revokeObjectURL(imageUrl);
        function region(x, y, width, height) {
          return {
            left: Math.round(image.naturalWidth * x),
            top: Math.round(image.naturalHeight * y),
            width: Math.round(image.naturalWidth * width),
            height: Math.round(image.naturalHeight * height)
          };
        }
        resolve({
          slipNumber: region(0.01, 0.06, 0.34, 0.08),
          date: region(0.58, 0.02, 0.41, 0.10),
          client: region(0.02, 0.135, 0.58, 0.06),
          total: region(0.62, 0.64, 0.36, 0.06)
        });
      };
      image.onerror = function () {
        URL.revokeObjectURL(imageUrl);
        reject(new Error("The selected image could not be opened."));
      };
      image.src = imageUrl;
    });
  }

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractLoadPromise) return tesseractLoadPromise;
    tesseractLoadPromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
      script.async = true;
      script.onload = function () {
        if (window.Tesseract) {
          resolve(window.Tesseract);
          return;
        }
        tesseractLoadPromise = null;
        reject(new Error("The OCR library did not initialize."));
      };
      script.onerror = function () {
        tesseractLoadPromise = null;
        reject(new Error("The OCR library could not be downloaded."));
      };
      document.head.appendChild(script);
    });
    return tesseractLoadPromise;
  }

  async function recognizeSaleSlip(file) {
    var scanButton = document.getElementById("sale-scan-button");
    var pageScanButton = document.getElementById("scan-sale-slip");
    var newSaleButton = document.getElementById("new-sale-scan");
    var worker = null;
    scanButton.disabled = true;
    if (pageScanButton) pageScanButton.disabled = true;
    if (newSaleButton) newSaleButton.disabled = true;
    document.getElementById("sale-scan-status").textContent = "Loading on-device text recognition…";
    try {
      var tesseract = await loadTesseract();
      document.getElementById("sale-scan-status").textContent = "Reading the slip on this device…";
      var preparedFile = await prepareSaleSlipImage(file);
      var regions = await getSaleSlipRegions(preparedFile).catch(function (error) {
        console.error("Could not measure the slip photo; reading the whole page only.", error);
        return null;
      });
      worker = await tesseract.createWorker("eng");
      var result = await worker.recognize(preparedFile);
      var fields = parseScannedSaleSlip(result.data.text);
      if (!regions) {
        reportScannedSaleSlip(fields, result.data.confidence);
        return;
      }

      await worker.setParameters({
        tessedit_pageseg_mode: tesseract.PSM.SINGLE_LINE,
        tessedit_char_whitelist: "0123456789"
      });
      var slipResult = await worker.recognize(preparedFile, { rectangle: regions.slipNumber });
      var slipDigits = slipResult.data.text.match(/\d{1,20}/);
      if (slipDigits) fields.slipNumber = slipDigits[0];

      await worker.setParameters({
        tessedit_pageseg_mode: tesseract.PSM.RAW_LINE,
        tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz &'.-_"
      });
      var clientResult = await worker.recognize(preparedFile, { rectangle: regions.client });
      var scannedClient = cleanScannedClientName(clientResult.data.text);
      if (scannedClient.replace(/[^A-Za-z0-9]/g, "").length >= 3) fields.clientName = scannedClient;

      await worker.setParameters({
        tessedit_pageseg_mode: tesseract.PSM.RAW_LINE,
        tessedit_char_whitelist: "0123456789"
      });
      var dateResult = await worker.recognize(preparedFile, { rectangle: regions.date });
      var dateDigits = dateResult.data.text.match(/\d+/g);
      var dateFields = dateDigits ? parseScannedSaleSlip(dateDigits.join("/")) : { date: "" };
      if (dateFields.date) fields.date = dateFields.date;

      await worker.setParameters({
        tessedit_pageseg_mode: tesseract.PSM.SINGLE_LINE,
        tessedit_char_whitelist: "0123456789,/."
      });
      var totalResult = await worker.recognize(preparedFile, { rectangle: regions.total });
      var scannedAmount = parseAmountFromSlipLine(totalResult.data.text);
      if (scannedAmount > 0) fields.amount = scannedAmount;

      reportScannedSaleSlip(fields, result.data.confidence);
    } catch (error) {
      console.error("Could not scan the sale slip.", error);
      reportScannedSaleSlip({ slipNumber: "", date: "", clientName: "", amount: 0 }, NaN);
    } finally {
      if (worker) {
        try {
          await worker.terminate();
        } catch (error) {
          console.error("Could not stop the sale-slip OCR worker.", error);
        }
      }
      scanButton.disabled = false;
      if (pageScanButton) pageScanButton.disabled = false;
      if (newSaleButton) newSaleButton.disabled = false;
    }
  }

  function reportScannedSaleSlip(fields, confidence) {
    var scan = { slipNumber: fields.slipNumber, date: fields.date, clientName: fields.clientName, amount: fields.amount };
    var applied = applyScannedSaleSlip(scan);
    var confidenceText = Number.isFinite(confidence) ? " OCR confidence: " + Math.round(confidence) + "%." : "";
    document.getElementById("sale-scan-status").textContent =
      "Scan complete. " + applied.details.join("; ") + "." + confidenceText + " Check the values before saving.";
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
    var dailyGroups = Object.create(null);
    sales.forEach(function (sale) {
      var date = sale.date || "";
      if (!dailyGroups[date]) dailyGroups[date] = { date: date, count: 0, amount: 0 };
      dailyGroups[date].count += 1;
      dailyGroups[date].amount += Number(sale.amount) || 0;
    });
    var dailySales = Object.keys(dailyGroups).map(function (date) { return dailyGroups[date]; });
    document.getElementById("daily-sales-table").innerHTML = dailySales.map(function (day) {
      return "<tr><td>" + (day.date ? escapeHtml(day.date) : "Date not recorded") + "</td><td>" + day.count +
        '</td><td class="numeric">' + money(day.amount) + "</td></tr>";
    }).join("");
    showEmpty("daily-sales-empty", dailySales.length === 0);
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
      var actions = canEditData()
        ? '<td><button class="row-action danger editor-only" data-delete-sale="' + escapeHtml(sale.id) + '" type="button">Delete</button></td>'
        : "<td></td>";
      return "<tr><td>" + escapeHtml(sale.date) + "</td><td>" + escapeHtml(sale.slipNumber || "—") + "</td><td>" +
        escapeHtml(clientName(sale.clientId)) + "</td><td>" +
        escapeHtml(sale.description) + "</td><td>" + statusHtml(sale.status) + '</td><td class="numeric">' + money(sale.amount) +
        "</td>" + actions + "</tr>";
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
      var actionCell = canEditData()
        ? '<td><button class="row-action danger editor-only" data-delete-payment="' + escapeHtml(group.id) + '" type="button">Delete</button></td>'
        : "<td></td>";
      return "<tr><td>" + (group.date ? escapeHtml(group.date) : "Date not recorded") + "</td><td>" +
        escapeHtml(clientId ? clientName(clientId) : "Deleted client") + "</td><td>" +
        escapeHtml(paymentDescription(group)) + '</td><td class="numeric">' + money(group.amount) +
        "</td><td>" + escapeHtml(group.notes) + "</td>" + actionCell + "</tr>";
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
        (canEditData() ? '<div class="client-actions"><button class="row-action editor-only" data-edit-client="' + escapeHtml(client.id) + '" type="button">Edit details</button>' +
        '<button class="row-action danger editor-only" data-delete-client="' + escapeHtml(client.id) + '" type="button">Delete</button></div>' : "") + "</article>";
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

  function showAuthError(message) {
    document.getElementById("auth-error").textContent = message || "";
  }

  function showLogin() {
    if (migrationCandidate) initialLocalState = cloneAppData(migrationCandidate);
    currentUser = null;
    workspaceRole = "";
    cloudHydrated = false;
    migrationCandidate = null;
    passwordRecoveryPending = false;
    document.body.classList.remove("authenticated", "migration-pending");
    delete document.body.dataset.role;
    document.getElementById("auth-shell").hidden = false;
    document.getElementById("migration-shell").hidden = true;
    document.getElementById("login-form").hidden = false;
    document.getElementById("request-password-reset").hidden = false;
    document.getElementById("password-reset-form").hidden = true;
    document.getElementById("sign-out").hidden = true;
    document.getElementById("account-label").hidden = true;
    showAuthError("");
  }

  function showPasswordRecovery() {
    passwordRecoveryPending = true;
    document.getElementById("auth-shell").hidden = false;
    document.getElementById("migration-shell").hidden = true;
    document.getElementById("login-form").hidden = true;
    document.getElementById("request-password-reset").hidden = true;
    document.getElementById("password-reset-form").hidden = false;
    showAuthError("Choose a new password with at least 12 characters.");
  }

  function showWorkspaceApp() {
    document.body.classList.add("authenticated");
    document.body.classList.remove("migration-pending");
    document.body.dataset.role = workspaceRole;
    document.getElementById("auth-shell").hidden = true;
    document.getElementById("migration-shell").hidden = true;
    document.getElementById("sign-out").hidden = false;
    document.getElementById("account-label").textContent = currentUser.email + " · " + workspaceRole;
    document.getElementById("account-label").hidden = false;
    document.getElementById("access-tab").hidden = workspaceRole !== "owner";
    renderAll();
    if (workspaceRole === "owner") loadMembers();
  }

  function showMigrationPrompt(localData) {
    migrationCandidate = cloneAppData(localData);
    document.body.classList.add("authenticated", "migration-pending");
    document.body.dataset.role = workspaceRole;
    document.getElementById("auth-shell").hidden = true;
    document.getElementById("migration-shell").hidden = false;
    document.getElementById("sign-out").hidden = false;
    document.getElementById("account-label").textContent = currentUser.email + " · " + workspaceRole;
    document.getElementById("account-label").hidden = false;
    var count = localData.clients.length + " clients, " + localData.sales.length + " sales, and " +
      localData.payments.length + " payments";
    document.getElementById("migration-summary").textContent = "This device has " + count +
      ". Choose whether to import it into the empty shared workspace.";
    document.getElementById("migration-error").textContent = "";
    var canInitialize = workspaceRole === "owner" || workspaceRole === "editor";
    document.getElementById("import-local-data").hidden = !canInitialize;
    document.getElementById("start-empty").hidden = !canInitialize;
    if (!canInitialize) {
      document.getElementById("migration-summary").textContent += " Ask the host to sign in and initialize the workspace.";
    }
  }

  function readSharedWorkspace() {
    return supabaseClient.from("shared_workspace")
      .select("payload,revision")
      .eq("id", 1)
      .single()
      .then(function (result) {
        if (result.error) throw result.error;
        return result.data;
      });
  }

  function applySharedWorkspace(row) {
    state = normalizeAppData(row.payload || {});
    lastSyncedState = cloneAppData(state);
    workspaceRevision = Number(row.revision) || 0;
    cloudHydrated = true;
    migrationCandidate = null;
    localStorage.removeItem(STORAGE_KEY);
    showWorkspaceApp();
    setSaveStatus("Connected · shared workspace");
  }

  function loadSharedSession(user) {
    currentUser = user;
    showAuthError("");
    return supabaseClient.from("workspace_members")
      .select("role")
      .eq("user_id", user.id)
      .single()
      .then(function (membershipResult) {
        if (membershipResult.error) throw membershipResult.error;
        if (!membershipResult.data || !["owner", "editor", "viewer"].includes(membershipResult.data.role)) {
          throw new Error("This login has no workspace access. Ask the host to activate it.");
        }
        workspaceRole = membershipResult.data.role;
        return readSharedWorkspace();
      })
      .then(function (row) {
        var emptyWorkspace = !hasRecords(normalizeAppData(row.payload || {}));
        if (Number(row.revision) === 0 && emptyWorkspace && hasRecords(initialLocalState)) {
          workspaceRevision = 0;
          showMigrationPrompt(initialLocalState);
          initialLocalState = { clients: [], sales: [], payments: [] };
          return;
        }
        applySharedWorkspace(row);
        initialLocalState = { clients: [], sales: [], payments: [] };
      });
  }

  function writeInitialWorkspace(payload) {
    return supabaseClient.from("shared_workspace").update({
      payload: payload,
      revision: 1,
      updated_at: new Date().toISOString(),
      updated_by: currentUser.id
    }).eq("id", 1).eq("revision", 0).select("revision").maybeSingle().then(function (result) {
      if (result.error) throw result.error;
      if (!result.data) throw new Error("The shared workspace was initialized by another user. Sign in again to load it.");
      return result.data;
    });
  }

  function refreshSharedWorkspace() {
    if (!sharedMode || !currentUser || pendingWrites > 0 || migrationCandidate) return Promise.resolve(false);
    return readSharedWorkspace().then(function (row) {
      var latestRevision = Number(row.revision) || 0;
      if (latestRevision > workspaceRevision) {
        applySharedWorkspace(row);
        setSaveStatus("Shared data updated");
        return true;
      }
      return false;
    });
  }

  function loadMembers() {
    if (!currentUser || workspaceRole !== "owner") return Promise.resolve();
    return supabaseClient.from("workspace_members")
      .select("user_id,email,display_name,role")
      .order("email")
      .then(function (result) {
        if (result.error) throw result.error;
        var otherMembers = (result.data || []).filter(function (member) { return member.user_id !== currentUser.id; });
        document.getElementById("members-table").innerHTML = otherMembers.map(function (member) {
          var roleControl = member.role === "owner"
            ? '<span class="role-label">Owner</span>'
            : '<select class="member-role" data-member-id="' + escapeHtml(member.user_id) + '">' +
              '<option value="viewer"' + (member.role === "viewer" ? " selected" : "") + ">Viewer</option>" +
              '<option value="editor"' + (member.role === "editor" ? " selected" : "") + ">Editor</option></select>";
          var accountActions = '<div class="member-actions">' +
            '<button class="button button-outline member-reset" type="button" data-member-email="' + escapeHtml(member.email) + '">Send reset link</button>' +
            (member.role === "owner" ? "" :
              '<button class="button button-danger member-remove" type="button" data-member-id="' + escapeHtml(member.user_id) + '">Remove</button>') +
            "</div>";
          return "<tr><td>" + escapeHtml(member.display_name || member.email) + "<br><span class=\"field-help\">" +
            escapeHtml(member.email) + "</span></td><td>" + escapeHtml(member.role) + "</td><td>" +
            roleControl + "</td><td>" + accountActions + "</td></tr>";
        }).join("");
        showEmpty("members-empty", otherMembers.length === 0);
      }).catch(function (error) {
        console.error("Could not load workspace accounts.", error);
        document.getElementById("create-user-error").textContent = "Could not load accounts. Refresh and try again.";
      });
  }

  function startSharedApp() {
    document.body.dataset.authMode = "true";
    showLogin();
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      showAuthError("The secure login service did not load. Check your connection and refresh.");
      return;
    }
    supabaseClient = window.supabase.createClient(sharedConfig.supabaseUrl, sharedConfig.supabasePublishableKey);
    supabaseClient.auth.onAuthStateChange(function (event) {
      if (event === "SIGNED_OUT") showLogin();
      if (event === "PASSWORD_RECOVERY") showPasswordRecovery();
    });
    if (window.location.hash.indexOf("type=recovery") !== -1) showPasswordRecovery();
    supabaseClient.auth.getSession().then(function (result) {
      if (result.error) throw result.error;
      if (result.data.session && !passwordRecoveryPending) {
        return loadSharedSession(result.data.session.user);
      }
      return undefined;
    }).catch(function (error) {
      console.error("Could not restore the shared login.", error);
      showAuthError("Could not connect to the shared workspace. Check the Supabase setup and refresh.");
    });
    window.addEventListener("focus", function () {
      refreshSharedWorkspace().catch(function (error) {
        console.error("Could not refresh shared data.", error);
        setSaveStatus("Could not refresh shared data");
      });
    });
    window.setInterval(function () {
      refreshSharedWorkspace().catch(function (error) {
        console.error("Could not refresh shared data.", error);
        setSaveStatus("Could not refresh shared data");
      });
    }, 30000);
  }

  function openSaleDialog(scanned) {
    if (!requireEditAccess()) return false;
    document.getElementById("sale-form").reset();
    document.getElementById("sale-date").value = today.toISOString().slice(0, 10);
    document.getElementById("sale-received").value = "0.00";
    document.getElementById("sale-error").textContent = "";
    document.getElementById("sale-scan-status").textContent = "The photo is processed on this device. Review all fields before saving.";
    fillClientSelect(document.getElementById("sale-client"), false);
    pendingScanClientName = "";
    if (scanned) applyScannedSaleSlip(scanned);
    document.getElementById("sale-dialog").showModal();
    return true;
  }

  function startSaleSlipScan() {
    if (!document.getElementById("sale-dialog").open && !openSaleDialog()) return;
    document.getElementById("sale-slip-image").click();
  }

  function newSaleFromSlip() {
    if (openSaleDialog()) document.getElementById("sale-slip-image").click();
  }

  function roundCents(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  function applyScannedSaleSlip(scanned) {
    var details = [];
    var receivedInput = document.getElementById("sale-received");
    var matchedClient = findScannedClient(scanned.clientName);
    var newClientName = "";
    if (matchedClient) {
      var clientSelect = document.getElementById("sale-client");
      if (!Array.from(clientSelect.options).some(function (option) { return option.value === matchedClient.id; })) {
        fillClientSelect(clientSelect, false);
      }
      clientSelect.value = matchedClient.id;
      details.push("client " + matchedClient.name);
    } else if (scanned.clientName) {
      newClientName = scanned.clientName;
      details.push('client "' + scanned.clientName + '" will be added when you save');
    } else {
      details.push("client not detected");
    }

    if (scanned.date) {
      document.getElementById("sale-date").value = scanned.date;
      details.push("date " + scanned.date);
    } else {
      details.push("date not detected; today's date kept");
    }

    if (scanned.slipNumber) {
      document.getElementById("sale-slip-number").value = scanned.slipNumber;
      details.push("slip #" + scanned.slipNumber);
    } else {
      details.push("slip number not detected");
    }

    if (scanned.amount) {
      var amountInput = document.getElementById("sale-amount");
      amountInput.value = scanned.amount.toFixed(2);
      details.push("total " + money(scanned.amount));
      if (receivedInput.value !== "0.00" && receivedInput.value !== "") {
        receivedInput.value = roundCents(Math.min(Number(receivedInput.value) || 0, scanned.amount)).toFixed(2);
      }
    } else {
      var keptAmount = roundCents(document.getElementById("sale-amount").value);
      if (keptAmount > 0) details.push("total " + money(keptAmount) + " kept");
      else details.push("total not detected");
    }

    var descriptionInput = document.getElementById("sale-description");
    if (!descriptionInput.value || /\bScanned sale slip\b/i.test(descriptionInput.value)) {
      descriptionInput.value = scanned.slipNumber ? "Sale slip #" + scanned.slipNumber : "Scanned sale slip";
    }

    pendingScanClientName = newClientName;
    return { details: details, newClientName: newClientName };
  }

  function readSlipImage(file) {
    return new Promise(function (resolve) {
      var image = new Image();
      var imageUrl = URL.createObjectURL(file);
      image.onload = function () {
        URL.revokeObjectURL(imageUrl);
        resolve(image);
      };
      image.onerror = function () {
        URL.revokeObjectURL(imageUrl);
        resolve(null);
      };
      image.src = imageUrl;
    });
  }

  // Busy phones often save huge or sideways photos; normalise them so the OCR pass stays quick.
  function prepareSaleSlipImage(file) {
    return readSlipImage(file).then(function (image) {
      if (!image) return file;
      var maxSide = 2400;
      var failsOnCanvas = !image.naturalWidth || !image.naturalHeight;
      var scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      var canvas = failsOnCanvas ? null : document.createElement("canvas");
      var context = canvas ? canvas.getContext("2d") : null;
      if (!context) return file;
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.filter = "grayscale(1) contrast(1.35)";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return new Promise(function (resolve) {
        try {
          canvas.toBlob(function (blob) { resolve(blob || file); }, "image/jpeg", 0.92);
        } catch (error) {
          console.error("Could not prepare the slip image.", error);
          resolve(file);
        }
      });
    }).catch(function (error) {
      console.error("Could not open the slip image.", error);
      return file;
    });
  }

  function settleScannedClient(scan) {
    if (!scan.newClientName) return "";
    var client = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(),
      name: scan.newClientName,
      phone: "",
      email: "",
      address: "",
      notes: "Added from a scanned sale slip"
    };
    state.clients.push(client);
    saveState();
    renderAll();
    var clientSelect = document.getElementById("sale-client");
    var option = document.createElement("option");
    option.value = client.id;
    option.textContent = client.name;
    clientSelect.appendChild(option);
    clientSelect.value = client.id;
    scan.details.push("save this sale to keep the client");
    return client.id;
  }

  function openClientDialog(client) {
    if (!requireEditAccess()) return;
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
    if (!requireEditAccess()) return;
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
    if (!requireEditAccess()) return;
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
    if (name === "access" && workspaceRole !== "owner") return;
    document.querySelectorAll(".tab").forEach(function (tab) { tab.classList.toggle("active", tab.dataset.view === name); });
    document.querySelectorAll(".view").forEach(function (view) { view.classList.toggle("active", view.id === name + "-view"); });
    if (name === "reports") renderReport();
    if (name === "payments") renderPayments();
    if (name === "access") loadMembers();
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
    var rows = [["Date", "Slip number", "Client", "Description", "Status", "Sale amount", "Received", "Outstanding", "Notes"]];
    sales.forEach(function (sale) {
      rows.push([sale.date, sale.slipNumber || "", clientName(sale.clientId), sale.description, statusLabel(sale.status),
        sale.amount, sale.received, Math.max(0, Number(sale.amount) - Number(sale.received)), sale.notes || ""]);
    });
    rows.push([], ["Payments received (" + (month || "all months") + ")"],
      ["Payment date", "Slip number", "Client", "Description", "Status", "Sale amount", "Amount received", "Current outstanding", "Notes"]);
    var paymentTotal = 0;
    groupPayments(payments).forEach(function (group) {
      var sale = group.sales[0];
      var currentOutstanding = group.sales.reduce(function (sum, item) {
        return sum + Math.max(0, Number(item.amount) - Number(item.received));
      }, 0);
      paymentTotal += group.amount;
      rows.push([group.date || "Date not recorded", group.sales.length === 1 ? sale.slipNumber || "" : "",
        sale ? clientName(sale.clientId) : "Deleted client", paymentDescription(group), "", "", group.amount,
        group.sales.length ? currentOutstanding : "", group.notes]);
    });
    rows.push(["", "", "", "", "", "", "Total payments received", paymentTotal, ""]);
    var dueThroughMonth = outstanding(salesThroughMonth(month, clientId));
    rows.push([], ["Client breakdown (" + (month || "all months") + ")"],
      ["Client", "Transactions in period", "Sales", "Received", "Previous due", "Period due", "Overall due"]);
    clientBreakdownRows(month, clientId, sales).forEach(function (row) {
      rows.push([row.name, row.count, row.amount, row.received, row.previousDue, row.periodDue, row.overallDue]);
    });
    rows.push(["", "", "", "", "", "", "Overall due through selected month", dueThroughMonth, ""]);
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
      ["Record type", "Date", "Slip number", "Client", "Description", "Sale amount", "Payment received", "Current outstanding", "Notes"]
    ];
    sales.forEach(function (sale) {
      rows.push(["Sale", sale.date, sale.slipNumber || "", clientName(sale.clientId), sale.description, sale.amount, "",
        Math.max(0, Number(sale.amount) - Number(sale.received)), sale.notes || ""]);
    });
    groupPayments(payments).forEach(function (group) {
      var sale = group.sales[0];
      var currentOutstanding = group.sales.reduce(function (sum, item) {
        return sum + Math.max(0, Number(item.amount) - Number(item.received));
      }, 0);
      rows.push(["Payment", group.date || "Date not recorded", group.sales.length === 1 ? sale.slipNumber || "" : "",
        sale ? clientName(sale.clientId) : "Deleted client", paymentDescription(group), "", group.amount,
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
  document.getElementById("scan-sale-slip").addEventListener("click", startSaleSlipScan);
  document.getElementById("new-sale-scan").addEventListener("click", newSaleFromSlip);
  document.getElementById("sale-scan-button").addEventListener("click", function () {
    document.getElementById("sale-slip-image").click();
  });
  document.getElementById("sale-slip-image").addEventListener("change", function () {
    var file = this.files && this.files[0];
    this.value = "";
    if (!file) return;
    if ((file.type && file.type.indexOf("image/") !== 0) || file.size > 15 * 1024 * 1024) {
      document.getElementById("sale-scan-status").textContent =
        "Choose an image file smaller than 15 MB, or enter the details manually.";
      return;
    }
    if (!document.getElementById("sale-dialog").open && !openSaleDialog()) return;
    recognizeSaleSlip(file);
  });
  document.querySelectorAll("[data-close-dialog]").forEach(function (button) {
    button.addEventListener("click", function () { button.closest("dialog").close(); });
  });
  document.getElementById("add-client").addEventListener("click", function () { openClientDialog(); });
  document.getElementById("add-payment").addEventListener("click", openPaymentDialog);
  document.getElementById("add-client-collection").addEventListener("click", openClientCollectionDialog);
  document.getElementById("overview-month").addEventListener("change", renderOverview);
  document.getElementById("sale-client").addEventListener("change", function () { pendingScanClientName = ""; });
  document.querySelectorAll("#sale-dialog [data-close-dialog]").forEach(function (button) {
    button.addEventListener("click", function () { pendingScanClientName = ""; });
  });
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
    if (!requireEditAccess()) return;
    var amount = Number(document.getElementById("sale-amount").value);
    var received = Number(document.getElementById("sale-received").value);
    var error = document.getElementById("sale-error");
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(received) || received < 0 || received > amount) {
      error.textContent = "Enter a sale amount greater than zero and a received amount between zero and the sale amount.";
      return;
    }
    var status = received >= amount ? "paid" : received > 0 ? "partial" : "unpaid";
    var clientId = document.getElementById("sale-client").value;
    if (!clientId && pendingScanClientName) clientId = settleScannedClient({ newClientName: pendingScanClientName, details: [] });
    if (!clientId) {
      error.textContent = "Choose a client, or scan a slip with a client name on it.";
      return;
    }
    pendingScanClientName = "";
    var saleId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
    var sale = {
      id: saleId,
      clientId: clientId,
      date: document.getElementById("sale-date").value,
      slipNumber: document.getElementById("sale-slip-number").value.trim(),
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
    if (!requireEditAccess()) return;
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
    if (!requireEditAccess()) return;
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
    if (!requireEditAccess()) return;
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
    if (!canEditData() && event.target.closest("[data-delete-sale], [data-delete-payment], [data-edit-client], [data-delete-client]")) {
      requireEditAccess();
      return;
    }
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
    var rows = [["Record type", "ID", "Client", "Date", "Slip number", "Name or description", "Phone", "Email", "Address", "Status", "Amount", "Received", "Outstanding", "Notes"]];
    state.clients.forEach(function (client) {
      rows.push(["Client", client.id, client.name, "", "", "", client.phone, client.email, client.address, "", "", "", "", client.notes]);
    });
    state.sales.forEach(function (sale) {
      rows.push(["Sale", sale.id, clientName(sale.clientId), sale.date, sale.slipNumber || "", sale.description, "", "", "",
        statusLabel(sale.status), sale.amount, sale.received, Math.max(0, Number(sale.amount) - Number(sale.received)), sale.notes || ""]);
    });
    groupPayments(state.payments).forEach(function (group) {
      var sale = group.sales[0];
      rows.push(["Payment", group.id, sale ? clientName(sale.clientId) : "Deleted client", group.date || "",
        group.sales.length === 1 ? sale.slipNumber || "" : "", paymentDescription(group), "", "", "", "", "", group.amount, "", group.notes]);
    });
    downloadCsv("sales-data-backup.csv", rows);
  });
  document.getElementById("login-form").addEventListener("submit", function (event) {
    event.preventDefault();
    if (!supabaseClient) {
      showAuthError("The secure login service is unavailable. Refresh and try again.");
      return;
    }
    var button = this.querySelector("button[type='submit']");
    button.disabled = true;
    showAuthError("");
    supabaseClient.auth.signInWithPassword({
      email: document.getElementById("login-email").value.trim(),
      password: document.getElementById("login-password").value
    }).then(function (result) {
      if (result.error) throw result.error;
      return loadSharedSession(result.data.user);
    }).catch(function (error) {
      console.error("Could not sign in to the shared workspace.", error);
      showAuthError("Sign in failed or this account is not activated for the workspace. Check the details or contact the host.");
      if (supabaseClient) supabaseClient.auth.signOut().catch(function (signOutError) {
        console.error("Could not clear the rejected login session.", signOutError);
      });
    }).then(function () {
      button.disabled = false;
    });
  });
  document.getElementById("request-password-reset").addEventListener("click", function () {
    if (!supabaseClient) {
      showAuthError("The secure login service is unavailable. Refresh and try again.");
      return;
    }
    var email = document.getElementById("login-email").value.trim();
    if (!email) {
      showAuthError("Enter your email address first, then choose Set or reset password.");
      document.getElementById("login-email").focus();
      return;
    }
    var button = this;
    button.disabled = true;
    showAuthError("");
    supabaseClient.auth.resetPasswordForEmail(email).then(function (result) {
      if (result.error) throw result.error;
      showAuthError("If this account exists, a password reset email has been sent.");
    }).catch(function (error) {
      console.error("Could not request a password reset.", error);
      showAuthError("Could not send the reset email. Check your connection and try again.");
    }).then(function () {
      button.disabled = false;
    });
  });
  document.getElementById("password-reset-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var password = document.getElementById("new-password").value;
    if (password.length < 12) {
      showAuthError("Use a password with at least 12 characters.");
      return;
    }
    var button = this.querySelector("button[type='submit']");
    button.disabled = true;
    showAuthError("");
    supabaseClient.auth.updateUser({ password: password }).then(function (result) {
      if (result.error) throw result.error;
      passwordRecoveryPending = false;
      document.getElementById("new-password").value = "";
      return loadSharedSession(result.data.user);
    }).catch(function (error) {
      console.error("Could not update the account password.", error);
      showAuthError("Could not update the password. Open the latest reset email and try again.");
    }).then(function () {
      button.disabled = false;
    });
  });
  document.getElementById("sign-out").addEventListener("click", function () {
    if (!supabaseClient) return;
    this.disabled = true;
    supabaseClient.auth.signOut().then(function (result) {
      if (result.error) throw result.error;
      showLogin();
    }).catch(function (error) {
      console.error("Could not sign out of the shared workspace.", error);
      alert("Could not sign out. Check your connection and try again.");
    }).then(function () {
      document.getElementById("sign-out").disabled = false;
    });
  });
  document.getElementById("import-local-data").addEventListener("click", function () {
    if (!migrationCandidate || !requireEditAccess()) return;
    if (!confirm("Import this device's clients, sales, and payments into the empty shared workspace?")) return;
    var button = this;
    button.disabled = true;
    writeInitialWorkspace(migrationCandidate).then(readSharedWorkspace).then(applySharedWorkspace).catch(function (error) {
      console.error("Could not import this device's data.", error);
      document.getElementById("migration-error").textContent = "The import failed. Check the connection and try again.";
      button.disabled = false;
    });
  });
  document.getElementById("start-empty").addEventListener("click", function () {
    if (!migrationCandidate || !requireEditAccess()) return;
    if (!confirm("Start with an empty shared workspace? This device's saved data will not be imported.")) return;
    var button = this;
    button.disabled = true;
    writeInitialWorkspace({ clients: [], sales: [], payments: [] }).then(readSharedWorkspace).then(applySharedWorkspace).catch(function (error) {
      console.error("Could not initialize an empty shared workspace.", error);
      document.getElementById("migration-error").textContent = "The workspace could not be initialized. Check the connection and try again.";
      button.disabled = false;
    });
  });
  document.getElementById("members-table").addEventListener("change", function (event) {
    var select = event.target.closest(".member-role");
    if (!select || workspaceRole !== "owner") return;
    var memberId = select.dataset.memberId;
    var role = select.value;
    select.disabled = true;
    supabaseClient.from("workspace_members").update({ role: role })
      .eq("user_id", memberId)
      .select("user_id")
      .maybeSingle()
      .then(function (result) {
        if (result.error) throw result.error;
        if (!result.data) throw new Error("The access role was not changed.");
        return loadMembers();
      }).catch(function (error) {
        console.error("Could not update the account role.", error);
        document.getElementById("create-user-error").textContent = "The role could not be updated. Refresh and try again.";
        loadMembers();
      });
  });
  document.getElementById("members-table").addEventListener("click", function (event) {
    if (workspaceRole !== "owner") return;
    var resetButton = event.target.closest(".member-reset");
    if (resetButton) {
      var email = resetButton.dataset.memberEmail;
      var feedback = document.getElementById("members-feedback");
      resetButton.disabled = true;
      feedback.textContent = "";
      supabaseClient.auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + window.location.pathname
      }).then(function (result) {
        if (result.error) throw result.error;
        feedback.textContent = "Password reset email sent to " + email + ".";
      }).catch(function (error) {
        console.error("Could not send a team password reset email.", error);
        feedback.textContent = "Could not send the reset email. Check the connection and try again.";
      }).then(function () {
        resetButton.disabled = false;
      });
      return;
    }

    var removeButton = event.target.closest(".member-remove");
    if (!removeButton) return;
    var memberId = removeButton.dataset.memberId;
    if (!confirm("Remove this team account? Its login will be deleted and it will lose workspace access.")) return;
    var memberFeedback = document.getElementById("members-feedback");
    removeButton.disabled = true;
    memberFeedback.textContent = "";
    supabaseClient.functions.invoke("create-user", {
      body: { action: "remove", userId: memberId }
    }).then(function (result) {
      if (result.error) throw result.error;
      memberFeedback.textContent = "The team account was removed.";
      return loadMembers();
    }).catch(function (error) {
      console.error("Could not remove the workspace account.", error);
      memberFeedback.textContent = "Could not remove the account. Refresh and try again.";
      removeButton.disabled = false;
    });
  });
  document.getElementById("toggle-new-user-password").addEventListener("click", function () {
    var passwordInput = document.getElementById("new-user-password");
    var showPassword = passwordInput.type === "password";
    passwordInput.type = showPassword ? "text" : "password";
    this.textContent = showPassword ? "Hide" : "Show";
    this.setAttribute("aria-pressed", String(showPassword));
  });
  document.getElementById("create-user-form").addEventListener("submit", function (event) {
    event.preventDefault();
    if (workspaceRole !== "owner") {
      requireEditAccess();
      return;
    }
    var error = document.getElementById("create-user-error");
    var button = this.querySelector("button[type='submit']");
    var password = document.getElementById("new-user-password").value;
    if (password.length < 12) {
      error.textContent = "Use a password with at least 12 characters.";
      return;
    }
    error.textContent = "";
    button.disabled = true;
    supabaseClient.functions.invoke("create-user", {
      body: {
        displayName: document.getElementById("new-user-name").value.trim(),
        email: document.getElementById("new-user-email").value.trim(),
        password: password,
        role: document.getElementById("new-user-role").value
      }
    }).then(function (result) {
      if (result.error) throw result.error;
      document.getElementById("create-user-form").reset();
      document.getElementById("new-user-password").type = "password";
      document.getElementById("toggle-new-user-password").textContent = "Show";
      document.getElementById("toggle-new-user-password").setAttribute("aria-pressed", "false");
      document.getElementById("members-feedback").textContent = "Account created. Share its temporary password securely.";
      return loadMembers();
    }).catch(function (createError) {
      console.error("Could not create the workspace account.", createError);
      error.textContent = "Could not create the account. Check the email and try again.";
    }).then(function () {
      button.disabled = false;
    });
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
  if (sharedMode) {
    startSharedApp();
  } else {
    renderAll();
  }
}());
