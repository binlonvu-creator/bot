// Gửi lệnh vào game Aetheria qua Roblox Open Cloud (MessagingService)
const { SlashCommandBuilder, PermissionFlagsBits: P } = require('discord.js');

const admin = (name, desc) => new SlashCommandBuilder()
  .setName(name).setDescription(desc).setDefaultMemberPermissions(P.Administrator);

const commands = [
  admin('thongbao', 'Gửi thông báo vào game Roblox')
    .addStringOption(o => o.setName('noidung').setDescription('Nội dung').setRequired(true).setMaxLength(200)),
  admin('taocode', 'Tạo code nhận money trong game')
    .addStringOption(o => o.setName('ten').setDescription('Chữ không dấu, số hoặc _').setRequired(true).setMinLength(3).setMaxLength(20))
    .addIntegerOption(o => o.setName('money').setDescription('Số money').setRequired(true).setMinValue(0).setMaxValue(1000000))
    .addIntegerOption(o => o.setName('luot').setDescription('Số lượt dùng').setRequired(true).setMinValue(1).setMaxValue(100000)),
];

async function publish(payload) {
  const { ROBLOX_API_KEY, ROBLOX_UNIVERSE_ID } = process.env;
  if (!ROBLOX_API_KEY || !ROBLOX_UNIVERSE_ID) return '❌ Chưa điền ROBLOX_API_KEY hoặc ROBLOX_UNIVERSE_ID.';
  try {
    const res = await fetch(`https://apis.roblox.com/cloud/v2/universes/${ROBLOX_UNIVERSE_ID}:publishMessage`, {
      method: 'POST',
      headers: { 'x-api-key': ROBLOX_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: 'AetheriaDiscord', message: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return '✅ Đã gửi vào game (cần có server đang chạy để nhận).';
    return `❌ Roblox báo lỗi ${res.status}: ${(await res.text()).slice(0, 300)}`;
  } catch (e) {
    return `❌ Không kết nối được Roblox: ${e.message}`;
  }
}

// Gọi sau khi đã deferReply
async function handle(i) {
  if (!i.memberPermissions.has(P.Administrator)) return i.editReply('Chỉ admin dùng được lệnh này.');
  if (i.commandName === 'thongbao') {
    return i.editReply(await publish({ action: 'announce', text: i.options.getString('noidung') }));
  }
  const code = i.options.getString('ten').trim().toUpperCase();
  if (!/^[A-Z0-9_]{3,20}$/.test(code)) return i.editReply('Tên code chỉ gồm chữ không dấu, số hoặc _.');
  const money = i.options.getInteger('money');
  const uses = i.options.getInteger('luot');
  const result = await publish({ action: 'createcode', code, money, uses });
  return i.editReply(`${result}\nCode: **${code}** · ${money} money · ${uses} lượt`);
}

module.exports = { commands, handle, names: commands.map(c => c.name) };
