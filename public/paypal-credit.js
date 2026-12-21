const country = document.getElementById('country');
const checkout = document.getElementById('checkout');
const result = document.getElementById('result');
const amount = document.getElementById('amount').value;
const disablePayLaterControl = document.getElementById('disable-paylater');
let deviceData;

function showPayPalDiagnostics(creditButton, disablePayLater) {
  const sdkScript = Array.from(document.scripts).find(script => {
    try {
      const url = new URL(script.src);
      return url.hostname.endsWith('paypal.com') && url.pathname === '/sdk/js';
    } catch {
      return false;
    }
  });
  const sdkUrl = sdkScript ? new URL(sdkScript.src) : null;
  const parameterNames = [
    'enable-funding',
    'disable-funding',
    'currency',
    'buyer-country',
    'intent',
    'vault',
  ];
  const probe = (callback, unavailable) => {
    try {
      return callback();
    } catch (error) {
      return `Probe failed: ${error.message}`;
    }
  };
  const report = {
    sdk: sdkUrl
      ? `${sdkUrl.origin}${sdkUrl.pathname}`
      : 'PayPal SDK script not found',
    actualParameters: Object.fromEntries(
      parameterNames.map(name => [
        name,
        sdkUrl?.searchParams.get(name) || '(not set)',
      ]),
    ),
    disablePayLaterToggle: disablePayLater,
    getFundingSources:
      typeof paypal.getFundingSources === 'function'
        ? probe(
            () => paypal.getFundingSources(),
            'API unavailable in this SDK build',
          )
        : 'API unavailable in this SDK build',
    isFundingEligibleCredit:
      typeof paypal.isFundingEligible === 'function'
        ? probe(
            () => paypal.isFundingEligible(paypal.FUNDING.CREDIT),
            'API unavailable in this SDK build',
          )
        : 'API unavailable in this SDK build',
    creditButtonIsEligible: creditButton,
  };
  const output = document.getElementById('diagnostic-output');
  output.textContent = JSON.stringify(report, null, 2);
  console.info('PayPal SDK diagnostics:', report);
}

async function pay(tokenize) {
  if (checkout.inert) return;
  checkout.inert = true;
  result.textContent = 'Processing payment...';
  try {
    const payload = await tokenize();
    const response = await fetch('/api/sale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount,
        paymentMethodNonce: payload.nonce,
        deviceData,
      }),
    });
    const sale = await response.json();
    if (!response.ok || !sale.success)
      throw new Error(sale.message || sale.error || 'Payment failed.');
    result.textContent = `Transaction ${sale.transaction.id}: ${sale.transaction.status}.`;
    if (payload.type === 'PayPalAccount') {
      result.textContent += payload.creditFinancingOffered
        ? ' PayPal reported credit financing.'
        : ' No credit financing details returned.';
    }
    document.getElementById('reset').hidden = false;
  } catch (error) {
    result.textContent = error.message;
    checkout.inert = false;
  }
}

async function setupCards(client) {
  const fields = await braintree.hostedFields.create({
    client,
    styles: { input: { 'font-size': '16px', color: '#172c37' } },
    fields: {
      number: { selector: '#number', placeholder: '0000 0000 0000 0000' },
      expirationDate: { selector: '#expiration', placeholder: 'MM / YY' },
      cvv: { selector: '#cvv', placeholder: '123' },
    },
  });
  document.getElementById('card').addEventListener('submit', event => {
    event.preventDefault();
    pay(() => fields.tokenize());
  });
  document.getElementById('submit').disabled = false;
}

async function renderButton(instance, fundingSource, target, name) {
  const status = document.getElementById(`${target}-status`);
  try {
    if (!fundingSource) throw new Error('Funding source not supported');
    const button = paypal.Buttons({
      fundingSource,
      style: { layout: 'vertical', height: 46 },
      createOrder: () => {
        const paymentOptions = {
          flow: 'checkout',
          amount,
          currency: 'USD',
          intent: 'capture',
        };
        if (fundingSource === paypal.FUNDING.CREDIT)
          paymentOptions.offerCredit = true;
        return instance.createPayment(paymentOptions);
      },
      onApprove: data => pay(() => instance.tokenizePayment(data)),
      onCancel: () => {
        result.textContent = `${name} checkout canceled.`;
      },
      onError: () => {
        result.textContent = `${name} checkout failed.`;
      },
    });
    const isEligible = button.isEligible();
    if (fundingSource === paypal.FUNDING.CREDIT) {
      showPayPalDiagnostics(isEligible, disablePayLaterControl.checked);
    }
    if (!isEligible) {
      if (name === 'PayPal Credit') {
        const buyerCountry = country.value;
        status.textContent =
          buyerCountry &&
          buyerCountry !== 'auto' &&
          !['US', 'GB'].includes(buyerCountry)
            ? `PayPal Credit is not offered for ${buyerCountry} in this sandbox test. Try US or GB.`
            : 'PayPal reports Credit is unavailable. US/UK buyer country is not sufficient by itself; check that PayPal Credit is enabled for the linked merchant account.';
      } else {
        status.textContent = `${name} is not eligible for this checkout.`;
      }
      return;
    }
    await button.render(`#${target}`);
    status.textContent = '';
  } catch (error) {
    status.textContent = `${name} could not load: ${error.message}`;
  }
}

async function setupPayPal(client, sandbox) {
  const instance = await braintree.paypalCheckout.create({ client });
  const disablePayLater = disablePayLaterControl.checked;
  const options = {
    currency: 'USD',
    intent: 'capture',
    components: 'buttons,funding-eligibility',
    'enable-funding': 'credit',
  };
  if (disablePayLater) options['disable-funding'] = 'paylater';
  if (sandbox && country.value && country.value !== 'auto')
    options['buyer-country'] = country.value;
  await instance.loadPayPalSDK(options);
  await Promise.all([
    renderButton(instance, paypal.FUNDING.PAYPAL, 'wallet', 'PayPal'),
    renderButton(instance, paypal.FUNDING.CREDIT, 'credit', 'PayPal Credit'),
  ]);
}

async function initialize() {
  const response = await fetch('/client_token');
  if (!response.ok)
    throw new Error(
      `Braintree client token request failed (${response.status}).`,
    );
  const { clientToken } = await response.json();
  if (!clientToken) throw new Error('Braintree client token unavailable.');
  const client = await braintree.client.create({ authorization: clientToken });
  const sandbox =
    client.getConfiguration().gatewayConfiguration.environment === 'sandbox';
  document.getElementById('environment').textContent = sandbox
    ? 'Sandbox'
    : 'Live payments';
  if (sandbox) {
    const query = new URLSearchParams(location.search);
    const requestedCountry = query.get('country');
    country.value =
      requestedCountry === 'auto'
        ? 'auto'
        : (requestedCountry || 'US').toUpperCase();
    disablePayLaterControl.checked = query.get('disablePayLater') !== 'false';
    country.disabled = false;
    disablePayLaterControl.disabled = false;
    country.onchange = disablePayLaterControl.onchange = () => {
      query.set('country', country.value);
      query.set('disablePayLater', String(disablePayLaterControl.checked));
      location.search = query.toString();
    };
  } else {
    document.getElementById('paylater-setting').hidden = true;
  }
  try {
    const collector = await braintree.dataCollector.create({
      client,
      paypal: true,
      kount: true,
    });
    deviceData = collector.deviceData;
  } catch {
    console.warn('Device data unavailable.');
  }
  setupCards(client).catch(error => {
    document.getElementById('card-status').textContent =
      `Cards unavailable: ${error.message}`;
  });
  setupPayPal(client, sandbox).catch(error => {
    document.getElementById('wallets').textContent =
      `PayPal unavailable: ${error.message}`;
  });
}

initialize().catch(error => {
  document.getElementById('environment').textContent = 'Disconnected';
  document.getElementById('wallets').textContent = '';
  result.textContent = `Checkout unavailable: ${error.message}`;
});
