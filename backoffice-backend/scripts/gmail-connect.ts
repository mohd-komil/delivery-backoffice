import { resolve } from 'node:path';
import { z } from 'zod';
import { GMAIL_SEND_SCOPE, readGoogleDesktopCredentials } from '../src/operations/gmail-api';
import { prepareGmailTokenDestination, saveGmailToken, startGmailAuthorization } from './gmail-oauth-flow';

async function main() {
  const argumentsMap = new Map<string, string>();
  let replace = false;
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    if (name === '--replace') { if (replace) throw new Error('Duplicate --replace option'); replace = true; continue; }
    if (!name || !['--credentials','--sender','--token'].includes(name) || argumentsMap.has(name)) {
      throw new Error('Use --credentials FILE --sender EMAIL --token FILE, with optional --replace.');
    }
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error('Each setup option requires a value.');
    argumentsMap.set(name, value);
  }
  const sender = z.string().email().parse(argumentsMap.get('--sender'));
  const credentialsPath = resolve(argumentsMap.get('--credentials') ?? '.local/email/gmail-oauth-client.json');
  const privateDirectory = resolve(__dirname, '../.local/email');
  const tokenPath = await prepareGmailTokenDestination(resolve(argumentsMap.get('--token') ?? '.local/email/gmail-token.json'), replace, privateDirectory);
  const credentials = readGoogleDesktopCredentials(credentialsPath);
  const session = await startGmailAuthorization({ clientId: credentials.client_id, clientSecret: credentials.client_secret, sender });
  const cancel = () => { void session.cancel(); };
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    console.log(`Choose the Google account ${sender} and grant only permission to send email. No inbox-reading access is requested.`);
    console.log('Open this URL in Chrome and complete Google sign-in and consent yourself:');
    console.log(session.authorizationUrl);
    console.log('The callback listens only on 127.0.0.1 for up to 10 minutes. Keep this command running.');
    const grant = await session.result;
    await saveGmailToken(tokenPath, { version: 1, clientId: credentials.client_id, sender, scope: GMAIL_SEND_SCOPE,
      refreshToken: grant.refreshToken, createdAt: new Date().toISOString() }, replace, privateDirectory);
    console.log('Google authorization completed. The private Gmail token was saved; no email has been sent.');
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
}

void main().catch(() => {
  console.error('Gmail setup could not complete. Check the local Desktop OAuth JSON, output path and Google test-user access. Existing tokens were retained.');
  process.exitCode = 1;
});
