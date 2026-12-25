const guestVoice = process.env.GUEST_VOICE_CHANNEL_ID || '1570472546216706089';

module.exports = {
  guildId: process.env.GUILD_ID || '1480232409105699030',
  clientId: process.env.CLIENT_ID || '1465328470312747181',
  roles: {
    adm: '1481251362447823010',
    staff: '1481251363013791754',
    treasurer: '1481251364523741376',
    caller: '1481251363705851954',
    recruiter: '1481251365064806451',
    member: process.env.MEMBER_ROLE_ID || '1481251365131911314',
    guest: '1481251365857525782',
    core: process.env.CORE_ROLE_ID || '1525457393855500422',
    newcomer: process.env.NEWCOMER_ROLE_ID || '',
    noTag: '1495210632839172107'
  },
  channels: {
    emoji: '1586126152240734218',
    createEvent: '1481397653316178022',
    participate: '1481397657065754797',
    pingContent: '1515475884193222767',
    agenda: '1545083230955507862',
    worldBoss: '1526954695938019490',
    worldBossBuilds: '1526970793261666398',
    outpostBuilds: process.env.OUTPOST_BUILDS_CHANNEL_ID || '1538938316177547304',
    raidDragonBuilds: process.env.RAID_DRAGON_BUILDS_CHANNEL_ID || '1544704399945764974',
    deposit: '1481251393967886518',
    finance: '1481318081145077812',
    consultBalance: '1481284047526166731',
    bankLogs: '1481251396413296773',
    dpsMeter: '1482081003143958568',
    guildBalances: '1481251411726438435',
    adminPanel: '1486152824067719258',
    staff: '1481330015303106570',
    notifications: '1499357332231163924',
    archive: '1499357332231163924',
    register: '1492707388552253525',
    memberTutorial: '1515255057971548261',
    announcements: '1484312044772655154',
    rules: '1481325786710409357',
    registrationRequests: '1482334949540626462',
    guestVoice,
    memberExit: '1482334950639534110',
    memberList: '1482334951637516289',
    memberPanel: '1515255057971548261',
    memberRequests: '1516030220073963520',
    waitingVoice: '1492707400485179664',
    notagChat: '1481363760110243910',
    fameRankingTopic: '1525474439817465939',
    campaignAnnouncements: '1484312044772655154',
    giveaways: '1484312044772655154',
    inactivityNotice: '1518215036030685214',
    staffTutorial: '1516001418052501614',
    pveCareer: '1516001449505460235',
    killFeed: '1481317632140513395',
    deathFeed: '1525810975515611216',
    battleReports: process.env.ALBION_BATTLE_REPORT_CHANNEL_ID || '1481317632140513395',
    serviceMissions: process.env.SERVICE_MISSION_CHANNEL_ID || '1529155887120519179',
    wtsSellOrders: process.env.WTS_SELL_CHANNEL_ID || '1492305645628555334',
    wtbBuyOrders: process.env.WTB_BUY_CHANNEL_ID || '1540997572171141191'
  },
  importantChannels: [
    '1497902778771701800',
    '1486347262366978140',
    '1481397657065754797',
    '1481284047526166731',
    '1492707400485179664',
    '1515255057971548261'
  ],
  categories: {
    activeEvents: '1481251398246203402',
    closedEvents: '1511385037864570970'
  },
  guestChannelAccess: {
    readOnly: [
      '1492707388552253525',
      '1481325786710409357',
      '1481284047526166731'
    ],
    writable: [
      '1492305645628555334',
      '1540997572171141191'
    ],
    voice: [guestVoice]
  }
};
