// Checks your model key with made-up data:  npm run check:llm
import { config } from '../src/config.js';
import { askModel } from '../src/support/llm.js';

if (!config.llm.apiKey) {
  console.log('LLM_API_KEY is not set in .env, so support uses template answers.');
  process.exit(0);
}
try {
  const answer = await askModel('Where is my order?', (name) => ({ tool: name, status: 'PICKED_UP', minutes: 8 }));
  console.log(answer ? `OK with ${config.llm.model}: ${answer}` : 'The model did not use a tool.');
} catch (error) {
  console.log((error as Error).message);
}
process.exit(0);
