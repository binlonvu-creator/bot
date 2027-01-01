require('dotenv').config();
const fs = require('fs');
const path = require('path');
const {
  Client, GatewayIntentBits, Events, ChannelType, PermissionFlagsBits: P, MessageFlags,
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, EmbedBuilder,
} = require('discord.js');
const roblox = require('./roblox');

const { DISCORD_TOKEN, GUILD_ID, ADMIN_ROLE_ID, ADMIN_CHANNEL_ID } = process.env;
const PRODUCTS = {
  socap: { name: 'sơ cấp', price: 10000 },
  trungcap: { name: 'trung cấp', price: 18000 },
  dangcap: { name: 'đẳng cấp', price: 23000 },
};
const TEMP_ROLE = 'khacmua';
const EPHEMERAL = MessageFlags.Ephemeral;

// ---------- Lưu dữ liệu ----------
const FILE = path.join(process.env.DATA_DIR || '.', 'data.json');
let db = { payChannel: null, orders: {}, voice: {} };
if (fs.existsSync(FILE)) db = { ...db, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
db.products ??= PRODUCTS;
const save = () => fs.writeFileSync(FILE, JSON.stringify(db, null, 2));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, GatewayIntentBits.GuildVoiceStates,
  ],
});

// ---------- Tiện ích ----------
const row = (...c) => new ActionRowBuilder().addComponents(...c);
const btn = (id, label, style = ButtonStyle.Primary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const money = n => n.toLocaleString('vi-VN') + 'đ';

async function getRole(guild, name) {
  const roles = await guild.roles.fetch();
  return roles.find(r => r.name === name) || guild.roles.create({ name });
}

function createRoom(guild, name, userId, extra = {}) {
  const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.Connect, P.Speak];
  const overwrites = [
    { id: guild.id, deny: [P.ViewChannel] },
    { id: userId, allow },
    { id: client.user.id, allow: [...allow, P.ManageChannels] },
  ];
  if (ADMIN_ROLE_ID) overwrites.push({ id: ADMIN_ROLE_ID, allow });
  return guild.channels.create({ name, permissionOverwrites: overwrites, ...extra });
}

async function notifyAdmin(guild, text) {
  try {
    const target = ADMIN_CHANNEL_ID
      ? await guild.channels.fetch(ADMIN_CHANNEL_ID)
      : await guild.fetchOwner();
    await target.send(text);
  } catch (e) { console.error('Không báo được admin:', e.message); }
}

// ---------- Thanh toán ----------
async function removeTempRole(guild, userId) {
  if (Object.values(db.orders).some(o => o.userId === userId)) return;
  const member = await guild.members.fetch(userId);
  await member.roles.remove(await getRole(guild, TEMP_ROLE));
}

async function fulfill(guild, code) {
  const order = db.orders[code];
  if (!order) return false;
  delete db.orders[code]; // xoá trước để không xử lý 2 lần
  const product = db.products[order.product];
  try {
    const member = await guild.members.fetch(order.userId);
    await member.roles.add(await getRole(guild, product.name));
    save();
    await removeTempRole(guild, order.userId);
    const thanks = `🎉 Cảm ơn <@${order.userId}> đã mua role **${product.name}**! Thanh toán thành công.`;
    const channel = await guild.channels.fetch(order.channelId).catch(() => null);
    if (channel) {
      await channel.send(`${thanks}\nPhòng sẽ tự đóng sau 1 phút.`);
      setTimeout(() => channel.delete().catch(() => {}), 60000);
    }
    await member.send(thanks).catch(() => {});
    return true;
  } catch (e) {
    db.orders[code] = order;
    save();
    await notifyAdmin(guild, `⚠️ Đơn ${code} đã nhận tiền nhưng cấp role lỗi: ${e.message}`);
    return false;
  }
}

async function buy(i) {
  const key = i.values[0];
  const product = db.products[key];
  if (!product) return i.editReply('Sản phẩm này đã được gỡ khỏi cửa hàng.');
  const old = Object.values(db.orders).find(o => o.userId === i.user.id);
  if (old) return i.editReply(`Bạn đang có đơn chưa thanh toán: <#${old.channelId}>`);

  let code;
  const letters = 'BCDFGHKLMNPQRSTVXZ';
  do {
    code = 'DH' + Array.from({ length: 3 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (db.orders[code]);

  db.orders[code] = { userId: i.user.id, product: key, price: product.price, channelId: null, createdAt: Date.now() };
  try {
    await i.member.roles.add(await getRole(i.guild, TEMP_ROLE));
    const room = await createRoom(i.guild, `mua-${i.user.username}`, i.user.id);
    db.orders[code].channelId = room.id;
    save();
    const qr = 'https://vietqr.app/img?bank=BIDV&acc=96247CN63G&template=compact&showinfo=true' +
      `&holder=VU%20TIEN%20THINH&amount=${product.price}&des=${code}`;
    await room.send({
      content: `<@${i.user.id}>`,
      embeds: [new EmbedBuilder()
        .setTitle(`Thanh toán role ${product.name} - ${money(product.price)}`)
        .setDescription(`Quét mã QR bên dưới.\nNội dung chuyển khoản: **${code}**\nVui lòng giữ nguyên nội dung và số tiền.`)
        .setImage(qr)],
      components: [row(
        btn(`help:${code}`, 'Hỗ trợ'),
        btn(`cancel:${code}`, 'Huỷ đơn', ButtonStyle.Danger),
      )],
    });
    await i.editReply(`Đã tạo phòng thanh toán: <#${room.id}>`);
  } catch (e) {
    delete db.orders[code];
    save();
    throw e;
  }
}

// ---------- Đình chỉ ----------
function activeBans() {
  db.bans ??= {};
  for (const [id, ban] of Object.entries(db.bans)) if (ban.until <= Date.now()) delete db.bans[id];
  return db.bans;
}

// "30s", "10p", "2t", "1t30p" -> mili giây (sai định dạng trả về 0)
function parseTime(text) {
  const value = (text || '').toLowerCase().replace(/\s/g, '');
  if (!/^(\d{1,5}[spt])+$/.test(value)) return 0;
  const unit = { s: 1000, p: 60000, t: 3600000 };
  return [...value.matchAll(/(\d+)([spt])/g)].reduce((sum, m) => sum + Number(m[1]) * unit[m[2]], 0);
}

// ---------- Lệnh ----------
const admin = (name, desc) => new SlashCommandBuilder()
  .setName(name).setDescription(desc).setDefaultMemberPermissions(P.Administrator);

const commands = [
  admin('ticket', 'Tạo bảng mở phòng chat'),
  admin('voice', 'Tạo bảng mở phòng voice'),
  admin('pay', 'Tạo bảng bán role'),
  admin('checkpay', 'Liên kết kênh SePay hoặc duyệt đơn thủ công')
    .addStringOption(o => o.setName('ma').setDescription('Mã đơn cần duyệt tay')),
  admin('botcheck', 'Đọc thông báo nhận tiền trong kênh này và cấp role'),
  admin('dongphong', 'Đóng phòng vi phạm (gõ trong phòng đó)')
    .addBooleanOption(o => o.setName('dinhchi').setDescription('Có đình chỉ tạo phòng không').setRequired(true))
    .addStringOption(o => o.setName('thoigian').setDescription('Ví dụ: 30s, 10p, 2t, 1t30p'))
    .addStringOption(o => o.setName('lydo').setDescription('Lý do').setMaxLength(200)),
  admin('huydinhchi', 'Huỷ đình chỉ tạo phòng'),
  admin('adrole', 'Thêm role vào cửa hàng /pay')
    .addStringOption(o => o.setName('ten').setDescription('Tên role').setRequired(true).setMaxLength(50))
    .addIntegerOption(o => o.setName('gia').setDescription('Giá (đồng), ví dụ 30000').setRequired(true).setMinValue(2000)),
  admin('suarole', 'Chỉnh role đang bán trong /pay')
    .addRoleOption(o => o.setName('role').setDescription('Role cần chỉnh').setRequired(true))
    .addStringOption(o => o.setName('tenmoi').setDescription('Tên mới').setMaxLength(50))
    .addIntegerOption(o => o.setName('gia').setDescription('Giá mới (đồng)').setMinValue(2000))
    .addStringOption(o => o.setName('mau').setDescription('Màu mới, ví dụ #ff8800'))
    .addBooleanOption(o => o.setName('xoa').setDescription('Gỡ khỏi cửa hàng')),
  new SlashCommandBuilder().setName('moi').setDescription('Mời người vào phòng của bạn')
    .addUserOption(o => o.setName('user').setDescription('Người được mời').setRequired(true)),
  new SlashCommandBuilder().setName('kick').setDescription('Đưa người ra khỏi phòng của bạn')
    .addUserOption(o => o.setName('user').setDescription('Người cần kick').setRequired(true)),
  new SlashCommandBuilder().setName('cammic').setDescription('Cấm mic một người trong phòng voice của bạn')
    .addUserOption(o => o.setName('user').setDescription('Người bị cấm mic').setRequired(true)),
  new SlashCommandBuilder().setName('momic').setDescription('Mở mic lại cho một người')
    .addUserOption(o => o.setName('user').setDescription('Người được mở mic').setRequired(true)),
  new SlashCommandBuilder().setName('matkhau').setDescription('Đặt mật khẩu cho phòng của bạn')
    .addStringOption(o => o.setName('mk').setDescription('Để trống để xoá mật khẩu').setMinLength(4).setMaxLength(30)),
  new SlashCommandBuilder().setName('vaophong').setDescription('Vào phòng bằng mật khẩu')
    .addUserOption(o => o.setName('chuphong').setDescription('Chủ phòng').setRequired(true))
    .addStringOption(o => o.setName('matkhau').setDescription('Mật khẩu phòng').setRequired(true)),
  new SlashCommandBuilder().setName('ketthuc').setDescription('Kết thúc phòng của bạn'),
  ...roblox.commands,
];

const busy = new Set();
const wrongTries = new Map(); // chống dò mật khẩu

async function handle(i) {
  const { guild, user } = i;
  if (i.isChatInputCommand()) {
    const cmd = i.commandName;
    if (cmd === 'ticket' || cmd === 'voice') {
      return i.reply({
        content: 'Hãy ấn nút tạo phòng ở dưới để thảo luận',
        components: [row(btn(`new:${cmd}`, 'Tạo phòng'))],
      });
    }
    if (cmd === 'pay') {
      const menu = new StringSelectMenuBuilder().setCustomId('buy').setPlaceholder('Chọn sản phẩm')
        .addOptions(Object.entries(db.products).map(([value, p]) =>
          ({ value, label: `${p.name} - ${money(p.price)}` })));
      return i.reply({ content: 'Mua role vui lòng chọn sản phẩm', components: [row(menu)] });
    }
    await i.deferReply({ flags: EPHEMERAL });
    if (roblox.names.includes(cmd)) return roblox.handle(i);
    if (cmd === 'checkpay') {
      const code = i.options.getString('ma')?.trim().toUpperCase();
      if (code) return i.editReply(await fulfill(guild, code) ? `Đã duyệt đơn ${code}.` : 'Không duyệt được đơn này.');
      db.payChannel = i.channelId;
      save();
      return i.editReply(`Đã liên kết kênh này với SePay. Đơn đang chờ: ${Object.keys(db.orders).join(', ') || 'không có'}`);
    }
    if (cmd === 'botcheck') {
      db.payChannel = i.channelId;
      save();
      const messages = await i.channel.messages.fetch({ limit: 100 });
      let count = 0;
      for (const m of [...messages.values()].reverse()) if (await checkPayment(m)) count++;
      return i.editReply(`Đã kiểm tra ${messages.size} tin nhắn, cấp role cho ${count} đơn. Từ giờ bot tự theo dõi kênh này.`);
    }
    if (cmd === 'adrole') {
      const name = i.options.getString('ten').trim();
      const price = i.options.getInteger('gia');
      if (!name || name === TEMP_ROLE) return i.editReply('Tên role không hợp lệ.');
      const key = Object.keys(db.products).find(k => db.products[k].name === name) || `p${Date.now()}`;
      if (!db.products[key] && Object.keys(db.products).length >= 25) return i.editReply('Menu chỉ chứa tối đa 25 role.');
      const role = await getRole(guild, name);
      // Không bán role có quyền quản trị hoặc cao hơn bot
      const risky = [P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.BanMembers, P.KickMembers];
      if (role.id === guild.id || !role.editable || risky.some(p => role.permissions.has(p))) {
        return i.editReply('Không thể bán role này (có quyền quản trị hoặc nằm cao hơn bot).');
      }
      db.products[key] = { name, price };
      save();
      return i.editReply(`Đã thêm **${name}** giá ${money(price)}. Gõ lại /pay để đăng menu mới.`);
    }
    if (cmd === 'suarole') {
      const role = await guild.roles.fetch(i.options.getRole('role').id);
      const key = Object.keys(db.products).find(k => db.products[k].name === role.name);
      if (!key) return i.editReply('Role này chưa có trong cửa hàng. Dùng /adrole để thêm.');
      if (i.options.getBoolean('xoa')) {
        if (Object.values(db.orders).some(o => o.product === key)) {
          return i.editReply('Đang có đơn chờ thanh toán role này, chưa gỡ được.');
        }
        delete db.products[key];
        save();
        return i.editReply(`Đã gỡ **${role.name}** khỏi cửa hàng. Gõ lại /pay để cập nhật menu.`);
      }
      const name = i.options.getString('tenmoi')?.trim();
      const price = i.options.getInteger('gia');
      const color = i.options.getString('mau')?.trim();
      if (!name && !price && !color) return i.editReply('Hãy nhập ít nhất một mục cần chỉnh.');
      if (color && !/^#[0-9a-f]{6}$/i.test(color)) return i.editReply('Màu phải có dạng #ff8800.');
      if (name && (name === TEMP_ROLE || (await guild.roles.fetch()).some(r => r.name === name && r.id !== role.id))) {
        return i.editReply('Tên này đã được dùng.');
      }
      if ((name || color) && !role.editable) return i.editReply('Hãy kéo role của bot lên cao hơn role này.');
      if (name || color) await role.edit({ ...(name && { name }), ...(color && { color }) });
      if (name) db.products[key].name = name;
      if (price) db.products[key].price = price;
      save();
      return i.editReply(`Đã cập nhật **${db.products[key].name}** - ${money(db.products[key].price)}. Gõ lại /pay để cập nhật menu.`);
    }
    if (cmd === 'dongphong') {
      const isVoice = Boolean(db.voice[i.channelId]);
      const ownerId = isVoice ? db.voice[i.channelId] : i.channel.topic?.match(/^owner:(\d+)$/)?.[1];
      if (!ownerId) return i.editReply('Hãy gõ lệnh này trong phòng do thành viên tạo.');
      const suspend = i.options.getBoolean('dinhchi');
      const duration = parseTime(i.options.getString('thoigian'));
      if (suspend && !duration) return i.editReply('Nhập thời gian đình chỉ, ví dụ: 30s, 10p, 2t.');
      const reason = i.options.getString('lydo') || 'Vi phạm nội quy';
      const owner = await client.users.fetch(ownerId);
      let note = `🔒 Phòng của bạn trong **${guild.name}** đã bị admin đóng. Lý do: ${reason}.`;
      if (suspend) {
        const until = Date.now() + duration;
        activeBans()[ownerId] = { until, name: owner.username, reason };
        save();
        note += ` Bạn bị đình chỉ tạo phòng, hết hạn <t:${Math.ceil(until / 1000)}:R>.`;
      }
      await owner.send(note).catch(() => {});
      await i.editReply('Đang đóng phòng...');
      return isVoice ? closeVoice(guild, i.channelId) : i.channel.delete();
    }
    if (cmd === 'huydinhchi') {
      const list = Object.entries(activeBans()).slice(0, 25);
      if (!list.length) return i.editReply('Không có ai đang bị đình chỉ.');
      const menu = new StringSelectMenuBuilder().setCustomId('unban').setPlaceholder('Chọn người cần huỷ đình chỉ')
        .addOptions(list.map(([value, b]) => ({
          value, label: b.name, description: `Còn ${Math.ceil((b.until - Date.now()) / 60000)} phút - ${b.reason}`.slice(0, 100),
        })));
      return i.editReply({ content: 'Danh sách đang bị đình chỉ:', components: [row(menu)] });
    }
    if (cmd === 'vaophong') {
      const tries = (wrongTries.get(user.id) || []).filter(t => Date.now() - t < 600000);
      if (tries.length >= 5) return i.editReply('Sai quá nhiều lần, thử lại sau 10 phút.');
      const ownerId = i.options.getUser('chuphong').id;
      const password = i.options.getString('matkhau');
      const room = [...(await guild.channels.fetch()).values()].find(c => c &&
        (db.voice[c.id] === ownerId || c.topic === `owner:${ownerId}`) && db.pass?.[c.id] === password);
      if (!room) {
        wrongTries.set(user.id, [...tries, Date.now()]);
        return i.editReply('Sai mật khẩu hoặc phòng không tồn tại.');
      }
      if (room.permissionOverwrites.cache.get(user.id)?.deny.has(P.ViewChannel)) {
        return i.editReply('Bạn đã bị chủ phòng đuổi khỏi phòng này.');
      }
      await room.permissionOverwrites.edit(user.id,
        { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, Connect: true, Speak: true });
      await room.send(`<@${user.id}> đã vào phòng bằng mật khẩu.`);
      return i.editReply(`Bạn đã vào được: <#${room.id}>`);
    }
    // Các lệnh của chủ phòng
    if (i.channel.topic !== `owner:${user.id}` && db.voice[i.channelId] !== user.id) return i.editReply('Chỉ chủ phòng dùng được lệnh này trong phòng của mình.');
    if (cmd === 'moi') {
      const target = i.options.getUser('user');
      if (target.bot || target.id === user.id) return i.editReply('Không thể mời người này.');
      const key = `${i.channelId}:${target.id}`;
      db.invites ??= {};
      db.invites[key] = true;
      save();
      try {
        await target.send({
          content: `📩 <@${user.id}> mời bạn vào phòng **${i.channel.name}** trong server **${guild.name}**.`,
          components: [row(
            btn(`inv:yes:${i.channelId}`, 'Đồng ý', ButtonStyle.Success),
            btn(`inv:no:${i.channelId}`, 'Từ chối', ButtonStyle.Danger),
          )],
        });
      } catch {
        delete db.invites[key];
        save();
        return i.editReply('Không gửi được lời mời vì người này đang chặn tin nhắn riêng.');
      }
      return i.editReply('Đã gửi lời mời, đang chờ trả lời.');
    }
    if (cmd === 'kick') {
      const target = i.options.getUser('user');
      if (target.id === user.id || target.id === client.user.id) return i.editReply('Không thể kick chủ phòng hoặc bot.');
      const key = `${i.channelId}:${target.id}`;
      const pending = db.invites?.[key];
      if (pending) { delete db.invites[key]; save(); }
      const member = await guild.members.fetch(target.id);
      if (member.permissions.has(P.Administrator)) return i.editReply('Không thể đuổi admin server.');
      await i.channel.permissionOverwrites.edit(target.id, { ViewChannel: false, Connect: false });
      if (member.voice.channelId === i.channelId) await member.voice.disconnect();
      await i.channel.send(`<@${target.id}> đã bị đưa ra khỏi phòng.`);
      return i.editReply('Đã kick.');
    }
    if (cmd === 'matkhau') {
      const password = i.options.getString('mk');
      db.pass ??= {};
      if (password) db.pass[i.channelId] = password;
      else delete db.pass[i.channelId];
      save();
      return i.editReply(password
        ? `Đã đặt mật khẩu. Người khác vào bằng lệnh: /vaophong chuphong:@${user.username} matkhau:...`
        : 'Đã xoá mật khẩu.');
    }
    if (cmd === 'cammic' || cmd === 'momic') {
      if (!db.voice[i.channelId]) return i.editReply('Lệnh này chỉ dùng trong phòng voice.');
      const target = i.options.getUser('user');
      const member = await guild.members.fetch(target.id);
      if (target.id === user.id || target.bot || member.permissions.has(P.Administrator)) {
        return i.editReply('Không thể áp dụng cho người này.');
      }
      await i.channel.permissionOverwrites.edit(target.id, { Speak: cmd === 'momic' });
      // Ngắt kết nối để quyền mới có hiệu lực ngay khi vào lại
      if (member.voice.channelId === i.channelId) await member.voice.disconnect();
      await i.channel.send(`<@${target.id}> ${cmd === 'momic' ? 'được mở mic' : 'bị cấm mic'}, hãy vào lại phòng.`);
      return i.editReply('Xong.');
    }
    await i.editReply('Đang đóng phòng...');
    return db.voice[i.channelId] ? closeVoice(guild, i.channelId) : i.channel.delete();
  }

  if (i.isStringSelectMenu() && i.customId === 'buy') {
    await i.deferReply({ flags: EPHEMERAL });
    return buy(i);
  }
  if (i.isStringSelectMenu() && i.customId === 'unban') {
    await i.deferUpdate();
    if (!i.memberPermissions.has(P.Administrator)) return;
    const id = i.values[0];
    delete activeBans()[id];
    save();
    const target = await client.users.fetch(id);
    await target.send(`✅ Bạn đã được huỷ đình chỉ tạo phòng trong **${guild.name}**.`).catch(() => {});
    return i.editReply({ content: `Đã huỷ đình chỉ <@${id}>.`, components: [] });
  }
  if (!i.isButton()) return;
  await i.deferReply({ flags: EPHEMERAL });
  const [action, arg] = i.customId.split(':');

  if (action === 'new' && activeBans()[user.id]) {
    return i.editReply(`Bạn đang bị đình chỉ tạo phòng, hết hạn <t:${Math.ceil(db.bans[user.id].until / 1000)}:R>.`);
  }

  if (action === 'new' && arg === 'ticket') {
    const old = (await guild.channels.fetch()).find(c => c?.topic === `owner:${user.id}`);
    if (old) return i.editReply(`Bạn đã có phòng: <#${old.id}>`);
    const room = await createRoom(guild, `phong-${user.username}`, user.id,
      { topic: `owner:${user.id}`, parent: i.channel.parentId });
    await room.send(`<@${user.id}> là chủ phòng.\n\`/moi @user\` để mời người\n\`/kick @user\` để đưa người ra khỏi phòng\n\`/ketthuc\` để kết thúc phòng`);
    return i.editReply(`Đã tạo phòng: <#${room.id}>`);
  }

  if (action === 'new' && arg === 'voice') {
    const old = Object.keys(db.voice).find(id => db.voice[id] === user.id);
    if (old && guild.channels.cache.has(old)) return i.editReply(`Bạn đã có phòng: <#${old}>`);
    const room = await createRoom(guild, `Phòng của ${user.username}`, user.id,
      { type: ChannelType.GuildVoice, parent: i.channel.parentId });
    db.voice[room.id] = user.id;
    save();
    await room.send(`<@${user.id}> là chủ phòng.\n\`/moi @user\` để mời người\n\`/kick @user\` để đuổi người\n\`/cammic @user\`, \`/momic @user\` để cấm, mở mic\n\`/matkhau\` để đặt mật khẩu\nNgắt kết nối để kết thúc phòng.`);
    const member = await guild.members.fetch(user.id);
    if (member.voice.channelId) await member.voice.setChannel(room);
    // Không ai vào sau 2 phút thì xoá
    setTimeout(() => {
      if (db.voice[room.id] && guild.voiceStates.cache.get(user.id)?.channelId !== room.id) closeVoice(guild, room.id);
    }, 120000);
    return i.editReply(`Vào phòng: <#${room.id}>. Khi bạn ngắt kết nối, phòng sẽ kết thúc.`);
  }

  if (action === 'inv') {
    const channelId = i.customId.split(':')[2];
    const key = `${channelId}:${user.id}`;
    if (!db.invites?.[key]) return i.editReply('Lời mời này không còn hiệu lực.');
    const room = await client.channels.fetch(channelId).catch(() => null);
    delete db.invites[key];
    save();
    await i.message.edit({ components: [] }).catch(() => {});
    if (!room) return i.editReply('Phòng đã kết thúc.');
    if (arg === 'no') {
      await room.send(`<@${user.id}> đã từ chối lời mời.`);
      return i.editReply('Bạn đã từ chối.');
    }
    await room.permissionOverwrites.edit(user.id,
      { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, Connect: true, Speak: true });
    await room.send(`<@${user.id}> đã đồng ý và vào phòng.`);
    return i.editReply(`Bạn đã vào phòng: <#${room.id}>`);
  }

  const order = db.orders[arg];
  if (!order) return i.editReply('Đơn này không còn hiệu lực.');
  if (order.userId !== user.id) return i.editReply('Đây không phải đơn của bạn.');
  if (action === 'help') {
    await notifyAdmin(guild, `🆘 <@${user.id}> cần hỗ trợ đơn **${arg}** (${db.products[order.product].name}) tại <#${order.channelId}>`);
    return i.editReply('Đã gửi yêu cầu, admin sẽ hỗ trợ bạn.');
  }
  if (action === 'cancel') {
    delete db.orders[arg];
    save();
    await removeTempRole(guild, user.id);
    await i.editReply('Đã huỷ đơn.');
    return i.channel.delete();
  }
}

client.on(Events.InteractionCreate, async i => {
  const key = i.user.id;
  if (busy.has(key)) return i.reply({ content: 'Đợi một chút nhé.', flags: EPHEMERAL }).catch(() => {});
  busy.add(key);
  try { await handle(i); }
  catch (e) {
    console.error(e);
    if (i.deferred) await i.editReply('Có lỗi, hãy báo admin.').catch(() => {});
  } finally { busy.delete(key); }
});

// ---------- Đọc thông báo SePay ----------
async function checkPayment(msg) {
  // Chỉ đọc tin của bot/webhook khác, bỏ qua tin người thường gõ
  if (msg.author.id === client.user.id || !(msg.author.bot || msg.webhookId)) return;
  const text = [
    msg.content,
    ...msg.embeds.flatMap(e => [e.title, e.description, e.footer?.text,
      ...e.fields.map(f => `${f.name}: ${f.value}`)]),
  ].filter(Boolean).join('\n').normalize('NFC').replace(/[*`_|]/g, '');
  console.log('Tin SePay:\n' + text);

  const code = Object.keys(db.orders).find(c =>
    text.toUpperCase().includes(c) && msg.createdTimestamp >= (db.orders[c].createdAt || 0));
  if (!code) return;
  const num = '(\\d{1,3}(?:[.,]\\d{3})+|\\d{4,})';
  const found = text.match(new RegExp(`\\+\\s*${num}`)) ||
    text.match(new RegExp(`số tiền[^\\d-]{0,15}${num}`, 'i'));
  const amount = found ? Number(found[1].replace(/[.,]/g, '')) : 0;
  const price = db.orders[code].price ?? db.products[db.orders[code].product].price;
  if (amount < price) {
    await notifyAdmin(msg.guild, `⚠️ Đơn ${code}: nhận ${money(amount)}, cần ${money(price)}. Kiểm tra lại, duyệt tay bằng /checkpay ma:${code}`);
    return false;
  }
  return fulfill(msg.guild, code);
}

client.on(Events.MessageCreate, async msg => {
  if (msg.channelId === db.payChannel) await checkPayment(msg).catch(console.error);
});

// ---------- Voice ----------
async function closeVoice(guild, id) {
  delete db.voice[id];
  save();
  await guild.channels.cache.get(id)?.delete().catch(console.error);
}

client.on(Events.VoiceStateUpdate, (before, after) => {
  const id = before.channelId;
  if (id && id !== after.channelId && db.voice[id] === before.id) closeVoice(before.guild, id);
});

client.once(Events.ClientReady, async () => {
  const guild = await client.guilds.fetch(GUILD_ID);
  await guild.commands.set(commands);
  // Dọn phòng voice còn sót sau khi khởi động lại
  for (const [id, owner] of Object.entries(db.voice)) {
    if (guild.voiceStates.cache.get(owner)?.channelId !== id) await closeVoice(guild, id);
  }
  // Đọc lại thông báo nhận được lúc bot tắt
  if (db.payChannel) {
    try {
      const channel = await guild.channels.fetch(db.payChannel);
      const messages = await channel.messages.fetch({ limit: 100 });
      for (const m of [...messages.values()].reverse()) await checkPayment(m);
    } catch (e) { console.error('Không đọc được kênh thanh toán:', e.message); }
  }
  console.log(`Bot đã chạy: ${client.user.tag}`);
});

client.login(DISCORD_TOKEN);
