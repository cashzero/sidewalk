import { chromium } from 'playwright';
try {
  const b = await chromium.connectOverCDP('http://localhost:9333', { timeout: 5000 });
  const s = await b.newBrowserCDPSession();
  await s.send('Browser.close').catch(() => {});
  console.log('sent Browser.close to the test Edge instance');
} catch (e) { console.log('no test instance listening on 9333'); }
