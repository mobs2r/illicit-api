const path = require('path');

const steamHeader = appId => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;

module.exports = function createIntegrationDownloads(rootDir) {
  return [
    {
      id: 'resupplylocker-mmm-page',
      title: 'ResupplyLocker · mmm.page',
      game: 'illicit.page',
      iconUrl: '/favicon.ico',
      iconLabel: 'RL',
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
      id: 'resupplylocker-webfishing-gdweave',
      title: 'ResupplyLocker · GDWeave',
      game: 'WEBFISHING',
      iconUrl: steamHeader('3146520'),
      iconLabel: 'WF',
      summary: 'Reviewed WEBFISHING bridge DLL, manifest, and optional fork configuration. Native saves remain untouched.',
      status: 'ready',
      format: 'zip',
      downloadFileName: 'ResupplyLocker-WEBFISHING-GDWeave.zip',
      installTarget: '<WEBFISHING>/GDWeave/mods/ResupplyLocker/',
      steps: [
        'Install GDWeave and its Lure dependency for WEBFISHING.',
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
      iconUrl: 'https://www.minecraft.net/etc.clientlibs/minecraft/clientlibs/main/resources/favicon.ico',
      iconLabel: 'MC',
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
      iconUrl: 'https://www.minecraft.net/etc.clientlibs/minecraft/clientlibs/main/resources/favicon.ico',
      iconLabel: 'MC',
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
      iconUrl: 'https://www.minecraft.net/etc.clientlibs/minecraft/clientlibs/main/resources/favicon.ico',
      iconLabel: 'MC',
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
      iconUrl: 'https://www.minecraft.net/etc.clientlibs/minecraft/clientlibs/main/resources/favicon.ico',
      iconLabel: 'MC',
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
      iconUrl: 'https://www.lua.org/favicon.ico',
      iconLabel: 'Lua',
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
      iconUrl: 'https://nodejs.org/static/images/favicons/favicon.png',
      iconLabel: 'JS',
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
      guideUrl: '/support/integrations/generic_http',
      requiresServerSecret: true,
      files: [
        ['support/integrations/generic_http/node/illicit-api-client.js', 'ResupplyLocker/resupplylocker-api-client.js']
      ]
    }
  ];
};
