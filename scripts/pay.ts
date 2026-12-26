// Plays the payment provider on your computer:  npm run pay -- <order_id> <amount>
import { config } from '../src/config.js';
import { sign } from '../src/payments/signature.js';

const [orderId, amount] = process.argv.slice(2);
if (!orderId || !amount) {
  console.log('Usage: npm run pay -- <order_id> <amount>');
  process.exit(1);
}

const body = JSON.stringify({
  id: `evt_${Date.now()}`,
  type: 'payment.succeeded',
  data: { order_id: orderId, amount: Number(amount) },
});
const response = await fetch(`http://localhost:${config.port}/api/payments/webhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-signature': sign(config.webhookSecret, body) },
  body,
});
console.log(response.status, await response.text());
process.exit(0);
