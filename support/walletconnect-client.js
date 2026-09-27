import EthereumProvider from '@walletconnect/ethereum-provider';

let provider;

async function authenticate({ projectId, apiBase = '', linkTicket = '' }) {
  if (!projectId) throw new Error('WalletConnect is not configured yet.');
  if (linkTicket && provider?.session) await provider.disconnect();
  if (linkTicket) provider = undefined;
  const appOrigin = new URL(apiBase || window.location.origin).origin;
  provider ||= await EthereumProvider.init({
    projectId,
    chains: [1],
    optionalChains: [1],
    showQrModal: true,
    methods: ['personal_sign'],
    events: ['accountsChanged', 'chainChanged', 'disconnect'],
    metadata: {
      name: 'Omerta Chat',
      description: 'Connect a wallet to Illicit ID',
      url: appOrigin,
      icons: [`${appOrigin}/assets/social/omerta-zap-dark.png`]
    },
    qrModalOptions: { themeMode: 'dark' }
  });
  const accounts = await provider.enable();
  const address = String(accounts?.[0] || '').toLowerCase();
  const chainId = Number(provider.chainId || 1);
  if (!address) throw new Error('No wallet account was selected.');
  const peerName = String(provider.session?.peer?.metadata?.name || '').toLowerCase();
  const walletApp = Object.entries({ robinhood: 'robinhood', metamask: 'metamask', phantom: 'phantom', rainbow: 'rainbow', rabby: 'rabby', trust: 'trust', coinbase: 'coinbase', ledger: 'ledger' }).find(([, name]) => peerName.includes(name))?.[0] || 'walletconnect';
  const challengeResponse = await fetch(`${apiBase}/api/auth/wallet/challenge`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, chainId, linkTicket, walletApp })
  });
  const challenge = await challengeResponse.json().catch(() => ({}));
  if (!challengeResponse.ok) throw new Error(challenge.error || 'Could not create a wallet sign-in challenge.');
  const signature = await provider.request({ method: 'personal_sign', params: [challenge.message, address] });
  const verifyResponse = await fetch(`${apiBase}/api/auth/wallet/verify`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId: challenge.challengeId, message: challenge.message, signature })
  });
  const result = await verifyResponse.json().catch(() => ({}));
  if (!verifyResponse.ok) throw new Error(result.error || 'Wallet signature verification failed.');
  return result;
}

window.OmertaWalletConnect = {
  authenticate,
  disconnect: async () => { if (provider?.session) await provider.disconnect(); provider = undefined; }
};
