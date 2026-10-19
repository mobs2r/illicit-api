const path = require('path');

const steamHeader = appId => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;
const serviceFavicon = domain => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`;

function normalizeEmbedId(value) {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 48);
}

function renderStaticEmbedTemplate(source, embedId) {
  const normalized = normalizeEmbedId(embedId);
  if (!normalized || normalized === 'static') return String(source || '');
  return String(source || '')
    .replaceAll('?embed=static', `?embed=${normalized}`)
    .replace("const EMBED_ID = 'static';", `const EMBED_ID = '${normalized}';`);
}

module.exports = function createIntegrationDownloads(rootDir) {
  return [
    {
      id: 'resupplylocker-mmm-page',
      title: 'ResupplyLocker · mmm.page',
      game: 'atlantis.chat',
      iconUrl: serviceFavicon('mmm.page'),
      iconLabel: 'RL',
      iconFit: 'contain',
      summary: 'Responsive iframe shell with route forwarding and OAuth handoff for the published mmm.page canvas.',
      status: 'ready',
      format: 'html',
      installTarget: 'mmm.page editor → Code Embed',
      steps: [
        'Open the published illicit.page project in mmm.page.',
        'Replace the entire existing Code Embed with this downloaded HTML fragment.',
        'Publish the mmm.page project, then verify ?art, ?arcade, and ?id=1.'
      ],
      directFile: path.join(rootDir, 'support', 'mmm-page-embed.html'),
      downloadFileName: 'ResupplyLocker-mmm-page.html',
      guideUrl: '/support/distribution',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-neocities',
      title: 'ResupplyLocker · Neocities',
      game: 'illicit.page',
      iconUrl: serviceFavicon('neocities.org'),
      iconLabel: 'NC',
      iconFit: 'contain',
      summary: 'Single-file Neocities relay with compact iframe sizing, public-route forwarding, and canonical metadata.',
      status: 'ready',
      format: 'html',
      installTarget: 'Neocities site dashboard → index.html',
      steps: [
        'Download this file and rename it to index.html.',
        'Replace the starter index.html in the Neocities site dashboard, then publish.',
        'Add the exact https://<site>.neocities.org origin to Railway EMBED_ALLOWED_ORIGINS and verify ?art, ?arcade, and ?id=1.'
      ],
      directFile: path.join(rootDir, 'support', 'neocities-embed.html'),
      downloadFileName: 'ResupplyLocker-Neocities.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-tumblr',
      title: 'ResupplyLocker · Tumblr',
      game: 'atlantis.chat',
      iconUrl: serviceFavicon('tumblr.com'),
      iconLabel: 'TU',
      iconFit: 'contain',
      summary: 'Atlantis Chat custom-theme relay for Tumblr. Tumblr receives the separate family-friendly build; restricted Omerta features stay on the direct site.',
      status: 'test',
      riskNote: 'The operator reports the Tumblr account is restored. Custom themes remain subject to Tumblr policies; current end-to-end publishing has not been reverified.',
      format: 'html',
      installTarget: 'Tumblr Custom Theme (experimental; account risk)',
      steps: [
        'Read the account-risk warning and Tumblr policies before using this layer.',
        'Enable Custom Theme for the Tumblr blog and open Edit HTML.',
        'Replace the complete theme source with this file, update the preview, and save.',
        'Add the exact https://<blog>.tumblr.com origin to the Atlantis Railway service ATLANTIS_EMBED_ALLOWED_ORIGINS and verify the public routes.'
      ],
      directFile: path.join(rootDir, 'support', 'tumblr-embed.html'),
      downloadFileName: 'ResupplyLocker-Tumblr.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-github-pages',
      title: 'ResupplyLocker · GitHub Pages',
      game: 'illicit.page',
      iconUrl: serviceFavicon('github.io'),
      iconLabel: 'GH',
      iconFit: 'contain',
      summary: 'Versioned static relay for a GitHub Pages root or project site, including project-path-safe route mirroring.',
      status: 'ready',
      format: 'html',
      installTarget: 'GitHub Pages publishing source → index.html',
      steps: [
        'Download this file as index.html in the root of the Pages publishing source.',
        'In repository Settings → Pages, deploy from that branch and root folder.',
        'Add the exact https://<owner>.github.io origin to Railway EMBED_ALLOWED_ORIGINS; project sites use that same origin without the repository path.'
      ],
      directFile: path.join(rootDir, 'support', 'github-pages-embed.html'),
      downloadFileName: 'ResupplyLocker-GitHub-Pages.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-cloudflare-pages',
      title: 'ResupplyLocker · Cloudflare Pages',
      game: 'illicit.page',
      iconUrl: serviceFavicon('pages.cloudflare.com'),
      iconLabel: 'CF',
      iconFit: 'contain',
      summary: 'Zero-build Cloudflare Pages relay for drag-and-drop or Git deployment on a pages.dev hostname.',
      status: 'ready',
      format: 'html',
      installTarget: 'Cloudflare Workers & Pages → static index.html',
      steps: [
        'Download this file, rename it to index.html, and put it in an otherwise empty folder.',
        'Create a Pages Direct Upload project and drag that folder into the dashboard, or use a no-build Git project.',
        'Add the exact https://<project>.pages.dev origin to Railway EMBED_ALLOWED_ORIGINS and verify the public routes.'
      ],
      directFile: path.join(rootDir, 'support', 'cloudflare-pages-embed.html'),
      downloadFileName: 'ResupplyLocker-Cloudflare-Pages.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-hot-page',
      title: 'ResupplyLocker · Hot Page',
      game: 'illicit.page',
      iconUrl: serviceFavicon('hot.page'),
      iconLabel: 'HP',
      iconFit: 'contain',
      summary: 'Free Hot Page relay with responsive iframe sizing, route forwarding, and canonical metadata.',
      status: 'test',
      riskNote: 'Built against Hot Page\'s current public HTML/CSS/JavaScript documentation, but this project has not yet published a live Hot Page instance. Keep the first deployment non-critical and confirm that Hot Page preserves the iframe and route-sync script.',
      format: 'html',
      installTarget: 'Hot Page site root → page document',
      steps: [
        'Create a Hot Page site and use its root page; the free plan is sufficient for this one-page relay.',
        'Replace the page document with this file, or recreate its head, body, style, and script in the Hot Page editor, then publish.',
        'Add the exact https://<site>.hot.page origin to Railway EMBED_ALLOWED_ORIGINS and verify ?art, ?arcade=typing, and ?id=1.'
      ],
      directFile: path.join(rootDir, 'support', 'hot-page-embed.html'),
      downloadFileName: 'ResupplyLocker-Hot-Page.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-static-host',
      title: 'ResupplyLocker · Static Host',
      game: 'illicit.page',
      iconUrl: serviceFavicon('illicit.page'),
      iconLabel: 'HTML',
      iconFit: 'contain',
      summary: 'Generic single-file relay for any HTTPS static host that permits JavaScript and cross-origin iframes.',
      status: 'ready',
      format: 'html',
      installTarget: 'Any HTTPS static host → index.html',
      steps: [
        'Download this file and publish it as index.html at the desired host.',
        'Copy the final HTTPS origin exactly, without a path or trailing slash.',
        'Add that origin to Railway EMBED_ALLOWED_ORIGINS and verify ?art, ?arcade, and ?id=1.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Static-Host.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-netlify',
      title: 'ResupplyLocker · Netlify',
      game: 'illicit.page',
      iconUrl: serviceFavicon('netlify.com'),
      iconLabel: 'NL',
      iconFit: 'contain',
      summary: 'Dedicated one-file Netlify Drop or Git relay with stable production-route forwarding.',
      status: 'ready',
      format: 'html',
      embedId: 'netlify',
      installTarget: 'Netlify project publish directory → index.html',
      steps: [
        'Download this file, rename it to index.html, and place it in an otherwise empty folder.',
        'Use Netlify Drop for a manual deployment or connect a repository for automatic deployment, then publish the project publicly.',
        'Add only the stable https://<site>.netlify.app origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Netlify.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-gitlab-pages',
      title: 'ResupplyLocker · GitLab Pages',
      game: 'illicit.page',
      iconUrl: serviceFavicon('gitlab.com'),
      iconLabel: 'GL',
      iconFit: 'contain',
      summary: 'Plain-HTML GitLab Pages relay for a repository-backed mirror on a stable gitlab.io address.',
      status: 'ready',
      format: 'html',
      embedId: 'gitlab-pages',
      installTarget: 'GitLab Pages public directory → index.html',
      steps: [
        'Create a GitLab project, add a public folder, and save this download as public/index.html.',
        'Use GitLab Pages setup for a plain HTML site so CI publishes the public directory.',
        'Add the final production origin shown by GitLab Pages to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-GitLab-Pages.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-codeberg-pages',
      title: 'ResupplyLocker · Codeberg Pages',
      game: 'illicit.page',
      iconUrl: serviceFavicon('codeberg.org'),
      iconLabel: 'CB',
      iconFit: 'contain',
      summary: 'Forgejo-backed open-source relay for a Codeberg Pages user or project address.',
      status: 'ready',
      format: 'html',
      embedId: 'codeberg-pages',
      installTarget: 'Codeberg repository pages branch → index.html',
      steps: [
        'Create a public Codeberg repository and a branch named pages, then save this file there as index.html.',
        'Configure the current Codeberg Pages Forgejo webhook for the user or project URL and push the pages branch.',
        'Add only the https://<user>.codeberg.page origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Codeberg-Pages.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-vercel',
      title: 'ResupplyLocker · Vercel',
      game: 'illicit.page',
      iconUrl: serviceFavicon('vercel.com'),
      iconLabel: '▲',
      iconFit: 'contain',
      summary: 'Static Vercel production relay for personal, non-commercial deployments.',
      status: 'restricted',
      riskNote: 'Vercel explicitly limits its free Hobby plan to personal, non-commercial use. Use a suitable paid plan before this mirror becomes part of an incorporated or commercial service.',
      format: 'html',
      embedId: 'vercel',
      installTarget: 'Vercel static project root → index.html',
      steps: [
        'Put this download in a small repository as index.html and import that repository into Vercel.',
        'Use the stable production domain rather than a per-deployment preview URL.',
        'Add that production origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Vercel.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-render-static',
      title: 'ResupplyLocker · Render Static',
      game: 'illicit.page',
      iconUrl: serviceFavicon('render.com'),
      iconLabel: 'RE',
      iconFit: 'contain',
      summary: 'Git-backed Render Static Site relay on a stable onrender.com production hostname.',
      status: 'ready',
      format: 'html',
      embedId: 'render-static',
      installTarget: 'Render Static Site publish directory → index.html',
      steps: [
        'Commit this download as index.html in a dedicated repository.',
        'Create a Render Static Site from the repository, leave the build command empty, and publish the directory containing index.html.',
        'Add the stable https://<site>.onrender.com origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Render-Static.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-firebase-hosting',
      title: 'ResupplyLocker · Firebase Hosting',
      game: 'illicit.page',
      iconUrl: serviceFavicon('firebase.google.com'),
      iconLabel: 'FB',
      iconFit: 'contain',
      summary: 'Firebase Hosting relay for a no-build static public directory and stable web.app hostname.',
      status: 'ready',
      format: 'html',
      embedId: 'firebase-hosting',
      installTarget: 'Firebase Hosting public directory → index.html',
      steps: [
        'Run firebase init hosting in an empty project folder and choose public as the public root.',
        'Replace public/index.html with this download, then run firebase deploy --only hosting.',
        'Add the https://<project>.web.app origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Firebase-Hosting.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-surge',
      title: 'ResupplyLocker · Surge',
      game: 'illicit.page',
      iconUrl: serviceFavicon('surge.sh'),
      iconLabel: 'SU',
      iconFit: 'contain',
      summary: 'CLI-published Surge relay for a stable surge.sh subdomain or owned custom domain.',
      status: 'ready',
      format: 'html',
      embedId: 'surge',
      installTarget: 'Surge project directory → index.html',
      steps: [
        'Save this download as index.html in an otherwise empty directory.',
        'Install the Surge CLI and run surge from that directory, choosing a stable HTTPS surge.sh subdomain.',
        'Add that exact production origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Surge.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-azure-static',
      title: 'ResupplyLocker · Azure Static Web Apps',
      game: 'illicit.page',
      iconUrl: serviceFavicon('azure.microsoft.com'),
      iconLabel: 'AZ',
      iconFit: 'contain',
      summary: 'Repository-backed Azure Static Web Apps relay for a stable production hostname.',
      status: 'restricted',
      riskNote: 'Azure describes its Free Static Web Apps plan as intended for personal projects and provides no SLA. Review the Standard plan before treating this mirror as incorporated production infrastructure.',
      format: 'html',
      embedId: 'azure-static',
      installTarget: 'Azure Static Web Apps source directory → index.html',
      steps: [
        'Commit this file as index.html in a small GitHub or Azure DevOps repository.',
        'Create a Static Web App with the no-framework preset and point the app and output locations to the directory containing index.html.',
        'Add the stable Azure production origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Azure-Static-Web-Apps.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-tilde',
      title: 'ResupplyLocker · Tilde Webspace',
      game: 'IndieWeb community hosting',
      iconUrl: serviceFavicon('tilde.town'),
      iconLabel: '~',
      iconFit: 'contain',
      summary: 'Community-hosted public_html relay for tilde servers that permit external HTTPS iframes and JavaScript.',
      status: 'test',
      riskNote: 'Tilde communities are independently operated. Confirm the chosen server rules, bandwidth expectations, and iframe policy with its administrator before uploading this relay.',
      format: 'html',
      embedId: 'tilde',
      installTarget: 'Tilde account ~/public_html/index.html',
      steps: [
        'Join a tilde community whose rules permit this external application relay.',
        'Upload this file as ~/public_html/index.html and ensure it is world-readable.',
        'Add the published tilde site origin—not its /~username path—to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Tilde-Webspace.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-nekoweb',
      title: 'ResupplyLocker · Nekoweb',
      game: 'IndieWeb community hosting',
      iconUrl: serviceFavicon('nekoweb.org'),
      iconLabel: 'NK',
      iconFit: 'contain',
      summary: 'Experimental one-file relay for the small-web Nekoweb community host.',
      status: 'test',
      riskNote: 'Nekoweb is a community platform rather than neutral infrastructure. Confirm its current content, embedding, automation, and bandwidth rules before publishing a full-app iframe.',
      format: 'html',
      embedId: 'nekoweb',
      installTarget: 'Nekoweb site root → index.html',
      steps: [
        'Review the current Nekoweb rules and confirm that a full-page external iframe is permitted.',
        'Upload this download as index.html using the site editor or supported deployment method.',
        'Add the exact https://<site>.nekoweb.org origin to Railway EMBED_ALLOWED_ORIGINS and redeploy.'
      ],
      directFile: path.join(rootDir, 'support', 'static-host-embed.html'),
      downloadFileName: 'ResupplyLocker-Nekoweb.html',
      guideUrl: '/support/embed-layers',
      requiresServerSecret: false
    },
    {
      id: 'resupplylocker-webfishing-thunderstore',
      title: 'ResupplyLocker · Thunderstore',
      game: 'WEBFISHING',
      iconUrl: steamHeader('3146520'),
      iconLabel: 'WF',
      summary: 'Mod-manager package for r2modman, Gale and Thunderstore. Pulls in GDWeave and Lure, then plays on a cloud profile with server wallet, web inventory and cloud-saved progression.',
      status: 'ready',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-WEBFISHING-Thunderstore.zip',
      installTarget: 'r2modman / Gale → Import local mod',
      thunderstore: true,
      steps: [
        'In r2modman or Gale, pick WEBFISHING, create a profile, and install GDWeave and Lure (or let the import pull them in).',
        'Import this ZIP as a local mod, then launch WEBFISHING through the mod manager with Steam running.',
        'Click the cloud button beside the save selector and connect. Tick the import box once to bring your current save\'s level and journal along.'
      ],
      guideUrl: '/support/integrations/webfishing_lure',
      requiresServerSecret: false,
      files: [
        ['support/integrations/webfishing_lure/thunderstore/manifest.json', 'manifest.json'],
        ['support/integrations/webfishing_lure/thunderstore/icon.png', 'icon.png'],
        ['support/integrations/webfishing_lure/thunderstore/README.md', 'README.md'],
        ['support/integrations/webfishing_lure/thunderstore/CHANGELOG.md', 'CHANGELOG.md'],
        ['support/integrations/webfishing_lure/gdweave/IllicitWebfishingBridge.dll', 'GDWeave/mods/ResupplyLocker/IllicitWebfishingBridge.dll'],
        ['support/integrations/webfishing_lure/gdweave/manifest.json', 'GDWeave/mods/ResupplyLocker/manifest.json'],
        ['support/integrations/webfishing_lure/gdweave/config.example.json', 'GDWeave/mods/ResupplyLocker/config.example.json']
      ]
    },
    {
      id: 'resupplylocker-webfishing-gdweave',
      title: 'ResupplyLocker · GDWeave',
      game: 'WEBFISHING',
      iconUrl: steamHeader('3146520'),
      iconLabel: 'WF',
      summary: 'Manual install of the same mod: Steam-authenticated cloud profile, authoritative wallet events, cloud-saved progression, isolated lobbies and web inventory trades. Native saves remain untouched.',
      status: 'ready',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-WEBFISHING-GDWeave.zip',
      installTarget: '<WEBFISHING>/GDWeave/mods/ResupplyLocker/',
      steps: [
        'Install GDWeave and Lure for WEBFISHING. Lure is required; GDWeave will not load ResupplyLocker without it.',
        'Extract the ResupplyLocker folder from this ZIP into GDWeave/mods.',
        'Start WEBFISHING through Steam and sign in with the same Steam account used on illicit.page.'
      ],
      guideUrl: '/support/integrations/webfishing_lure',
      requiresServerSecret: false,
      files: [
        ['support/integrations/webfishing_lure/gdweave/IllicitWebfishingBridge.dll', 'ResupplyLocker/IllicitWebfishingBridge.dll'],
        ['support/integrations/webfishing_lure/gdweave/manifest.json', 'ResupplyLocker/manifest.json'],
        ['support/integrations/webfishing_lure/gdweave/config.example.json', 'ResupplyLocker/config.example.json']
      ]
    },
    {
      id: 'resupplylocker-counter-strike-sourcemod',
      title: 'ResupplyLocker · SourceMod',
      game: 'Counter-Strike: Source / legacy CS:GO',
      iconUrl: 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/240/ea4cb35069726b8dd6dcad1be93d119dcbf4977d.ico',
      iconLabel: 'CS',
      summary: 'SourcePawn adapter for trusted SourceMod servers, with no CS2 or Node files mixed into the archive.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-CounterStrike-SourceMod.zip',
      installTarget: '<server>/addons/sourcemod/scripting/',
      steps: [
        'Copy the SourcePawn file into addons/sourcemod/scripting.',
        'Compile it with the SourceMod compiler for the server version you run.',
        'Keep API_SECRET in trusted server configuration and validate rewards on a private server.'
      ],
      guideUrl: '/support/integrations/counter_strike',
      requiresServerSecret: true,
      files: [
        ['support/integrations/counter_strike/sourcemod/scripting/illicit_economy.sp', 'ResupplyLocker/scripting/resupplylocker_economy.sp']
      ]
    },
    {
      id: 'resupplylocker-classic-counter-strike',
      title: 'ResupplyLocker · Classic Counter-Strike Locked Launch',
      game: 'Counter-Strike: Source and Counter-Strike 1.6',
      iconUrl: 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/240/ea4cb35069726b8dd6dcad1be93d119dcbf4977d.ico',
      iconLabel: 'CS',
      summary: 'SourceMod and AMX Mod X plugins that report opted-in Locked Launch players. The server stores a bridge token, not API_SECRET.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-Classic-CounterStrike-LockedLaunch.zip',
      installTarget: 'SourceMod scripting/ for CS:S, or AMX Mod X scripting/ for CS 1.6',
      steps: [
        'Register a server from the CS:S or Counter-Strike 1.6 Locked Launch panel and copy the one-time bridge token into the server convar.',
        'CS:S: compile illicit_locked_launch.sp with SourceMod and SteamWorks, then set illicit_locked_launch_url and illicit_locked_launch_token.',
        'CS 1.6: install the easy_http module, compile illicit_locked_launch.sma, set illicit_ll_url and illicit_ll_token, and enable server logging with log on.',
        'Players opt into the server id from their own Locked Launch session. The plugin posts events only for those Steam IDs.'
      ],
      guideUrl: '/support/integrations/counter_strike',
      requiresServerSecret: false,
      files: [
        ['support/integrations/counter_strike/sourcemod/scripting/illicit_locked_launch.sp', 'ResupplyLocker/sourcemod/scripting/illicit_locked_launch.sp'],
        ['support/integrations/counter_strike/amxmodx/scripting/illicit_locked_launch.sma', 'ResupplyLocker/amxmodx/scripting/illicit_locked_launch.sma'],
        ['support/integrations/counter_strike/amxmodx/scripting/include/easy_http.inc', 'ResupplyLocker/amxmodx/scripting/include/easy_http.inc'],
        ['support/css/README.md', 'ResupplyLocker/README.md']
      ]
    },
    {
      id: 'resupplylocker-counter-strike-sharp',
      title: 'ResupplyLocker · CounterStrikeSharp',
      game: 'Counter-Strike 2',
      iconUrl: 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/730/324b323045b09bace182f928f4104dfcd93cb7f3.ico',
      iconLabel: 'CS2',
      summary: 'Dedicated C# project for CounterStrikeSharp servers; SourceMod and custom Node adapters are excluded.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-CounterStrike2-CounterStrikeSharp.zip',
      installTarget: 'A CounterStrikeSharp plugin source/build directory',
      steps: [
        'Open the included C# project against the CounterStrikeSharp version installed on the server.',
        'Build the plugin and install the compiled output in the CounterStrikeSharp plugins directory.',
        'Load API_SECRET from server configuration and run a private reward and balance test.'
      ],
      guideUrl: '/support/integrations/counter_strike',
      requiresServerSecret: true,
      files: [
        ['support/integrations/counter_strike/counterstrikesharp/IllicitCounterStrike.cs', 'ResupplyLocker/IllicitCounterStrike.cs'],
        ['support/integrations/counter_strike/counterstrikesharp/IllicitCounterStrikeSharp.csproj', 'ResupplyLocker/ResupplyLockerCounterStrikeSharp.csproj']
      ]
    },
    {
      id: 'resupplylocker-counter-strike-node',
      title: 'ResupplyLocker · Counter-Strike Node',
      game: 'Counter-Strike server tools',
      iconUrl: 'https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/730/324b323045b09bace182f928f4104dfcd93cb7f3.ico',
      iconLabel: 'CS',
      summary: 'Standalone trusted Node HTTP bridge for custom Counter-Strike server stacks.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-CounterStrike-Node.zip',
      installTarget: 'Your trusted Counter-Strike server bridge process',
      steps: [
        'Copy the Node bridge into its own trusted server process.',
        'Set the API URL and API_SECRET through environment or server configuration.',
        'Map only server-verified events to its add, deduct, balance, and inventory helpers.'
      ],
      guideUrl: '/support/integrations/counter_strike',
      requiresServerSecret: true,
      files: [
        ['support/integrations/counter_strike/http_bridge/illicit-counterstrike-bridge.js', 'ResupplyLocker/resupplylocker-counterstrike-bridge.js']
      ]
    },
    {
      id: 'resupplylocker-fivem',
      title: 'ResupplyLocker · FiveM',
      game: 'Grand Theft Auto V / FiveM',
      iconUrl: steamHeader('271590'),
      iconLabel: 'V',
      summary: 'FiveM-only FXServer resource for trusted ESX or QBCore economy mirroring.',
      status: 'test',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-FiveM.zip',
      installTarget: '<FXServer>/resources/ResupplyLocker/',
      steps: [
        'Extract ResupplyLocker into the FiveM resources directory.',
        'Set the API URL, API_SECRET, account prefix, and ESX/QBCore mirror settings in server.cfg.',
        'Add ensure ResupplyLocker and verify add, deduct, and sync events on a private server.'
      ],
      guideUrl: '/support/integrations/fivem_redm_altv',
      requiresServerSecret: true,
      files: [
        ['support/integrations/fivem_redm_altv/fivem/fxmanifest.lua', 'ResupplyLocker/fxmanifest.lua'],
        ['support/integrations/fivem_redm_altv/fxserver/server.lua', 'ResupplyLocker/server.lua']
      ]
    },
    {
      id: 'resupplylocker-redm',
      title: 'ResupplyLocker · RedM',
      game: 'Red Dead Redemption 2 / RedM',
      iconUrl: steamHeader('1174180'),
      iconLabel: 'RDR',
      summary: 'RedM-only FXServer resource for trusted VORP-style economy mirroring.',
      status: 'test',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-RedM.zip',
      installTarget: '<FXServer>/resources/ResupplyLocker/',
      steps: [
        'Extract ResupplyLocker into the RedM resources directory.',
        'Set the API URL, API_SECRET, account prefix, and VORP mirror settings in server.cfg.',
        'Add ensure ResupplyLocker and verify add, deduct, and sync events on a private server.'
      ],
      guideUrl: '/support/integrations/fivem_redm_altv',
      requiresServerSecret: true,
      files: [
        ['support/integrations/fivem_redm_altv/redm/fxmanifest.lua', 'ResupplyLocker/fxmanifest.lua'],
        ['support/integrations/fivem_redm_altv/fxserver/server.lua', 'ResupplyLocker/server.lua']
      ]
    },
    {
      id: 'resupplylocker-altv',
      title: 'ResupplyLocker · alt:V',
      game: 'Grand Theft Auto V / alt:V',
      iconUrl: steamHeader('271590'),
      iconLabel: 'alt:V',
      summary: 'alt:V-only JavaScript resource with no FXServer or RedM files in the archive.',
      status: 'test',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-altV.zip',
      installTarget: '<alt:V server>/resources/ResupplyLocker/',
      steps: [
        'Extract ResupplyLocker into the alt:V server resources directory.',
        'Set illicitApiUrl and illicitApiKey in trusted server configuration or environment variables.',
        'Enable the ResupplyLocker resource and test its exported wallet helpers.'
      ],
      guideUrl: '/support/integrations/fivem_redm_altv',
      requiresServerSecret: true,
      files: [
        ['support/integrations/fivem_redm_altv/altv/resource.toml', 'ResupplyLocker/resource.toml'],
        ['support/integrations/fivem_redm_altv/altv/server.js', 'ResupplyLocker/server.js']
      ]
    },
    {
      id: 'resupplylocker-project-zomboid',
      title: 'ResupplyLocker · Project Zomboid',
      game: 'Project Zomboid',
      iconUrl: steamHeader('108600'),
      iconLabel: 'PZ',
      summary: 'Workshop-shaped Lua server mod for survival milestones, rare loot, factions, challenges, and wallet reads.',
      status: 'test',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-ProjectZomboid.zip',
      installTarget: '<server>/Zomboid/mods/ResupplyLocker/',
      steps: [
        'Extract ResupplyLocker into the server Zomboid/mods directory.',
        'Set the API URL and secret inside trusted server configuration.',
        'Enable the mod and wire its helpers to the server events you intend to reward.'
      ],
      guideUrl: '/support/integrations/project_zomboid',
      requiresServerSecret: true,
      files: [
        ['support/integrations/project_zomboid/mod.info', 'ResupplyLocker/mod.info'],
        ['support/integrations/project_zomboid/workshop.txt', 'ResupplyLocker/workshop.txt'],
        ['support/integrations/project_zomboid/media/lua/server/IllicitZomboid.lua', 'ResupplyLocker/media/lua/server/IllicitZomboid.lua']
      ]
    },
    {
      id: 'resupplylocker-minecraft-paper',
      title: 'ResupplyLocker · Paper + Vault',
      game: 'Minecraft: Java Edition',
      iconUrl: serviceFavicon('papermc.io'),
      iconLabel: 'MC',
      iconFit: 'contain',
      summary: 'Dedicated Paper/Vault Maven project with no Fabric, Forge, or Bedrock files.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-Minecraft-Paper.zip',
      installTarget: 'A Paper plugin build directory, then <server>/plugins/',
      steps: [
        'Build the included Maven project against the Paper and Vault versions used by your server.',
        'Place the compiled ResupplyLocker JAR in the Paper plugins directory.',
        'Keep API_SECRET in the server-side plugin configuration and test wallet mirroring.'
      ],
      guideUrl: '/support/integrations/minecraft',
      requiresServerSecret: true,
      files: [
        ['support/integrations/minecraft/paper/pom.xml', 'ResupplyLocker/pom.xml'],
        ['support/integrations/minecraft/paper/src/main/java/page/illicit/minecraft/IllicitApiClient.java', 'ResupplyLocker/src/main/java/page/illicit/minecraft/IllicitApiClient.java'],
        ['support/integrations/minecraft/paper/src/main/java/page/illicit/minecraft/IllicitEconomyPlugin.java', 'ResupplyLocker/src/main/java/page/illicit/minecraft/IllicitEconomyPlugin.java'],
        ['support/integrations/minecraft/paper/src/main/java/page/illicit/minecraft/IllicitVaultEconomy.java', 'ResupplyLocker/src/main/java/page/illicit/minecraft/IllicitVaultEconomy.java'],
        ['support/integrations/minecraft/paper/src/main/resources/config.yml', 'ResupplyLocker/src/main/resources/config.yml'],
        ['support/integrations/minecraft/paper/src/main/resources/plugin.yml', 'ResupplyLocker/src/main/resources/plugin.yml']
      ]
    },
    {
      id: 'resupplylocker-minecraft-fabric',
      title: 'ResupplyLocker · Fabric',
      game: 'Minecraft: Java Edition',
      iconUrl: serviceFavicon('fabricmc.net'),
      iconLabel: 'MC',
      iconFit: 'contain',
      summary: 'Fabric-only server-mod starter source. No Forge, Paper, or Bedrock adapter is included.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-Minecraft-Fabric.zip',
      installTarget: 'Your Fabric server-mod source project',
      steps: [
        'Copy the included ResupplyLocker HTTP bridge into a Fabric server-mod project.',
        'Call it only from server-side Fabric events and build for the Minecraft/Fabric versions you target.',
        'Load API_SECRET from server configuration; never include it in a client mod JAR.'
      ],
      guideUrl: '/support/integrations/minecraft',
      requiresServerSecret: true,
      files: [
        ['support/integrations/minecraft/fabric_forge/src/main/java/page/illicit/minecraftmod/IllicitMinecraftModBridge.java', 'ResupplyLocker/src/main/java/page/illicit/minecraftmod/IllicitMinecraftModBridge.java']
      ]
    },
    {
      id: 'resupplylocker-minecraft-forge',
      title: 'ResupplyLocker · Forge / NeoForge',
      game: 'Minecraft: Java Edition',
      iconUrl: serviceFavicon('minecraftforge.net'),
      iconLabel: 'MC',
      iconFit: 'contain',
      summary: 'Forge/NeoForge-only server-mod starter source. No Fabric, Paper, or Bedrock adapter is included.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-Minecraft-Forge.zip',
      installTarget: 'Your Forge or NeoForge server-mod source project',
      steps: [
        'Copy the included ResupplyLocker HTTP bridge into a Forge or NeoForge server-mod project.',
        'Call it only from server-side loader events and build for the Minecraft/loader versions you target.',
        'Load API_SECRET from server configuration; never include it in a client mod JAR.'
      ],
      guideUrl: '/support/integrations/minecraft',
      requiresServerSecret: true,
      files: [
        ['support/integrations/minecraft/fabric_forge/src/main/java/page/illicit/minecraftmod/IllicitMinecraftModBridge.java', 'ResupplyLocker/src/main/java/page/illicit/minecraftmod/IllicitMinecraftModBridge.java']
      ]
    },
    {
      id: 'resupplylocker-minecraft-bedrock',
      title: 'ResupplyLocker · Bedrock Proxy',
      game: 'Minecraft: Bedrock Edition',
      iconUrl: serviceFavicon('minecraft.net'),
      iconLabel: 'MC',
      iconFit: 'contain',
      summary: 'Standalone Node proxy helper for Bedrock servers and add-on companions.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-Minecraft-Bedrock.zip',
      installTarget: 'A trusted Bedrock server proxy process',
      steps: [
        'Copy the bridge into a trusted process beside the Bedrock server or proxy.',
        'Set the API URL and API_SECRET in server environment/configuration.',
        'Map verified Bedrock events to the exported wallet operations.'
      ],
      guideUrl: '/support/integrations/minecraft',
      requiresServerSecret: true,
      files: [
        ['support/integrations/minecraft/bedrock_proxy/bridge.js', 'ResupplyLocker/resupplylocker-bedrock-bridge.js']
      ]
    },
    {
      id: 'resupplylocker-http-lua',
      title: 'ResupplyLocker · Lua HTTP',
      game: 'Lua server runtime',
      iconUrl: serviceFavicon('lua.org'),
      iconLabel: 'Lua',
      iconFit: 'contain',
      summary: 'One trusted Lua HTTP helper, without the Node adapter or unrelated game files.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-HTTP-Lua.zip',
      installTarget: 'Your trusted Lua server scripts',
      steps: [
        'Copy the Lua helper into the trusted server runtime.',
        'Load the API URL and API_SECRET from server configuration.',
        'Map server-verified events to normalized wallet and inventory calls.'
      ],
      usageLanguage: 'lua',
      usageExample: `local ResupplyLocker = require("resupplylocker_api")

local function postJson(url, body, headers, done)
  PerformHttpRequest(url, function(status, response)
    done(status >= 200 and status < 300, response)
  end, "POST", body, headers)
end

local api = ResupplyLocker.new({
  api_url = GetConvar("illicit_api_url", "https://illicit.up.railway.app"),
  api_key = GetConvar("illicit_api_key", ""),
  post_json = postJson
})

-- Call only after your server has verified the event and player identity.
api:add_coins("fivem:player-42", 250, "quest_complete", function(ok, response)
  print(ok and "Reward recorded" or ("Reward failed: " .. tostring(response)))
end)`,
      guideUrl: '/support/integrations/generic_http',
      requiresServerSecret: true,
      files: [
        ['support/integrations/generic_http/lua/illicit_api.lua', 'ResupplyLocker/resupplylocker_api.lua']
      ]
    },
    {
      id: 'resupplylocker-http-node',
      title: 'ResupplyLocker · Node HTTP',
      game: 'Node.js server runtime',
      iconUrl: serviceFavicon('nodejs.org'),
      iconLabel: 'JS',
      iconFit: 'contain',
      summary: 'One trusted Node HTTP helper, without the Lua adapter or unrelated game files.',
      status: 'developer',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-HTTP-Node.zip',
      installTarget: 'Your trusted Node server process',
      steps: [
        'Copy the Node helper into the trusted server process.',
        'Load the API URL and API_SECRET from environment variables or server configuration.',
        'Map server-verified events to normalized wallet and inventory calls.'
      ],
      usageLanguage: 'javascript',
      usageExample: `const { IllicitApiClient } = require('./resupplylocker-api-client');

// ILLICIT_API_KEY stays in the trusted server environment.
const api = new IllicitApiClient({
  apiUrl: process.env.ILLICIT_API_URL,
  apiKey: process.env.ILLICIT_API_KEY
});

const accountId = api.accountId('game', 'player-42');

async function rewardVerifiedQuest() {
  // Call only after your server has verified the event and player identity.
  await api.add(accountId, 250, 'quest_complete');
  const wallet = await api.balance(accountId);
  console.log(wallet);
}

rewardVerifiedQuest().catch(console.error);`,
      guideUrl: '/support/integrations/generic_http',
      requiresServerSecret: true,
      files: [
        ['support/integrations/generic_http/node/illicit-api-client.js', 'ResupplyLocker/resupplylocker-api-client.js']
      ]
    }
  ];
};

module.exports.renderStaticEmbedTemplate = renderStaticEmbedTemplate;
module.exports.normalizeEmbedId = normalizeEmbedId;
