import { SlashCommandBuilder, MessageFlags, PermissionFlagsBits, EmbedBuilder } from 'discord.js';
import { dailyQuests, dayKey, rankFor, RULES } from './economy.js';
import { FAMILY_NAMES } from './lexicon.js';

export const commands = [
  new SlashCommandBuilder().setName('join').setDescription('Открыть книгу ауры в твоём голосовом канале'),
  new SlashCommandBuilder().setName('leave').setDescription('Закрыть книгу и выйти из голосового канала'),
  new SlashCommandBuilder().setName('aura').setDescription('Посмотреть книгу ауры и последние начисления')
    .addUserOption(option => option.setName('user').setDescription('Участник; по умолчанию ты')),
  new SlashCommandBuilder().setName('top').setDescription('Таблица ауры сервера')
    .addStringOption(option => option.setName('period').setDescription('Период').addChoices(
      { name: 'За всё время', value: 'all' }, { name: 'Последние 7 суток', value: 'week' })),
  new SlashCommandBuilder().setName('quests').setDescription('Три ежедневных задания и твой прогресс'),
  new SlashCommandBuilder().setName('memes').setDescription('Мемы и их базовая ценность'),
  new SlashCommandBuilder().setName('rules').setDescription('За что даётся аура и как работают комбо'),
  new SlashCommandBuilder().setName('status').setDescription('Проверить голос, очередь и распознавание'),
  new SlashCommandBuilder().setName('privacy').setDescription('Участие в обработке голоса и удаление данных')
    .addStringOption(option => option.setName('action').setDescription('Что сделать').setRequired(true).addChoices(
      { name: 'Включить участие', value: 'on' }, { name: 'Выключить участие', value: 'off' },
      { name: 'Статус и данные', value: 'status' }, { name: 'Удалить всю мою ауру', value: 'delete' })),
].map(command => command.setDMPermission(false).toJSON());

const embed = title => new EmbedBuilder().setColor(0xB7FF5C).setTitle(title);
const relative = time => time ? `<t:${Math.floor(time / 1000)}:R>` : 'пока нет';

export async function handleCommand(interaction, { store, voice, speech, nicknames, memes, settings }) {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (!interaction.inGuild() || interaction.guildId !== settings.guildId) {
      await interaction.reply({ content: 'Бот настроен для другого сервера.', flags: MessageFlags.Ephemeral });
      return;
    }
    const privateReply = ['privacy', 'quests', 'status', 'rules', 'memes'].includes(interaction.commandName);
    await interaction.deferReply(privateReply ? { flags: MessageFlags.Ephemeral } : {});
    const { guildId, user } = interaction;
    const date = dayKey(Date.now(), settings.timeZone);
    const quests = dailyQuests(guildId, date, memes);
    const me = await interaction.guild.members.fetch(user.id);

    switch (interaction.commandName) {
      case 'join': {
        if (!me.voice.channel) throw new Error('Сначала зайди в голосовой канал, затем вызови /join.');
        if (!interaction.channel?.isSendable()) throw new Error('Вызови /join в текстовом канале сервера.');
        await voice.join(me.voice.channel, interaction.channel);
        await interaction.editReply('🔮 Вошёл. Микрофон выключен, уши включены. Для участия — /privacy on.');
        break;
      }
      case 'leave': {
        const session = voice.sessions.get(guildId);
        if (!session) throw new Error('Я сейчас не в голосовом канале.');
        if (me.voice.channelId !== session.channelId && !me.permissions.has(PermissionFlagsBits.ManageGuild)) {
          throw new Error('Выйти попросить может участник моего голосового канала или управляющий сервером.');
        }
        voice.stop(guildId);
        await interaction.editReply('Книга закрыта. Аура сохранена, из голоса вышел.');
        break;
      }
      case 'privacy': {
        const action = interaction.options.getString('action', true);
        if (action === 'on') {
          store.setConsent(guildId, user.id, true);
          nicknames?.request(guildId, user.id, { force: true });
          await interaction.editReply('Участие включено. Пока мы в одном голосовом канале, твоя речь '
            + 'обрабатывается локально для начисления ауры. Аудио и расшифровки не сохраняются. '
            + 'Очки и причины начислений видны участникам сервера. Отключить: /privacy off.\n'
            + (await nicknames?.describe?.(guildId, user.id) ?? nicknames?.hint(me) ?? ''));
        } else if (action === 'off' || action === 'delete') {
          voice.revoke(guildId, user.id);
          const snapshot = store.nickname(guildId, user.id);
          if (action === 'delete') store.deleteUser(guildId, user.id);
          else store.setConsent(guildId, user.id, false);
          nicknames?.request(guildId, user.id, { snapshot, force: true });
          await interaction.editReply(action === 'delete'
            ? 'Твоя аура, история, сохранённый ник и согласие удалены на этом сервере. Участие выключено. '
              + 'Восстановление исходного ника поставлено в очередь. Если у бота нет прав, поменяй ник вручную.'
            : 'Участие выключено, обработка твоего голоса остановлена. Накопленная аура сохранена. '
              + 'Исходный ник восстановится, если у бота есть нужные права.');
        } else {
          await interaction.editReply(`Участие: **${store.profile(guildId, user.id).consent ? 'включено' : 'выключено'}**.\n`
            + 'Речь обрабатывается локально; аудио и текст не записываются на диск. В SQLite хранятся Discord ID, '
            + 'согласие, очки, личный эмодзи, мемные и антифарм-счётчики, причины начислений '
            + 'и исходный серверный ник для восстановления. '
            + 'История и дневные счётчики — 90 дней, '
            + 'общая аура — до удаления. Резервные копии, если их делает владелец, удаляются владельцем отдельно.\n'
            + '/privacy on · /privacy off · /privacy delete');
        }
        break;
      }
      case 'aura': {
        const target = interaction.options.getUser('user') ?? user;
        nicknames?.request(guildId, target.id, { force: true });
        const profile = store.profile(guildId, target.id);
        const today = store.day(guildId, target.id, date);
        const rank = rankFor(profile.total);
        const history = store.history(guildId, target.id, 3);
        const nicknameStatus = await nicknames?.describe?.(guildId, target.id);
        const symbol = profile.emoji ?? '✦';
        const card = embed('Книга ауры').setDescription(`${symbol} <@${target.id}> · **${rank.name}**`)
          .addFields(
            { name: 'Всего', value: `${symbol} ${profile.total}`, inline: true },
            { name: 'Получено сегодня', value: `${today.points} / ${settings.dailyCap}`, inline: true },
            { name: 'Штрафы сегодня', value: `−${today.penaltyPoints ?? 0} / ${RULES.dailyPenaltyCap}`, inline: true },
            { name: 'До нового ранга', value: rank.next ? String(rank.next - profile.total) : 'Ты на вершине', inline: true },
            { name: 'Коллекция за день', value: `${Object.keys(today.hits).length} мемов · ${today.families.length} категорий` },
            { name: 'Последние страницы', value: history.length ? history.map(event =>
              `**${event.points > 0 ? '+' : ''}${event.points}** ${relative(event.at)}\n${event.reasons.join(' · ')}`).join('\n\n').slice(0, 1024)
              : 'Первый мем ещё впереди. /privacy on → /join' });
        if (nicknameStatus) card.addFields({ name: 'Ник на сервере', value: nicknameStatus });
        await interaction.editReply({ embeds: [card], allowedMentions: { parse: [] } });
        break;
      }
      case 'top': {
        const weekly = interaction.options.getString('period') === 'week';
        const rows = store.top(guildId, weekly ? Date.now() - 7 * 86_400_000 : null);
        await interaction.editReply({ embeds: [embed(weekly ? 'Аура за последние 7 суток' : 'Зал абсолютной ауры')
          .setDescription(rows.length ? rows.map((row, index) =>
            `**${index + 1}.** ${row.emoji ?? '✦'} <@${row.user_id}> — **${row.points}**`).join('\n') : 'Пока пусто. Пора открыть книгу.')],
        allowedMentions: { parse: [] } });
        break;
      }
      case 'quests': {
        const today = store.day(guildId, user.id, date);
        const lines = quests.map(quest => `${today.quests.includes(quest.id) ? '✅' : '⬜'} **${quest.label}** — `
          + `${quest.description}. **+${quest.reward}**`);
        await interaction.editReply({ embeds: [embed(`Задания · ${date}`).setDescription(lines.join('\n\n'))
          .setFooter({ text: `Открыто мемов: ${Object.keys(today.hits).length}/5 · Категорий: ${today.families.length}/3 · Сброс в полночь ${settings.timeZone}` })] });
        break;
      }
      case 'memes': {
        await interaction.editReply({ embeds: [embed('Брейнрот-кодекс').setDescription(Object.entries(FAMILY_NAMES)
          .map(([family, name]) => `**${name}**\n${memes.filter(meme => meme.family === family)
            .map(meme => `${meme.label} (${meme.points})`).join(' · ')}`).join('\n\n'))
          .setFooter({ text: 'В скобках базовая аура. Первое открытие мема за день: ещё +3.' })] });
        break;
      }
      case 'rules': {
        await interaction.editReply({ embeds: [embed('Аура любит разнообразие').setDescription(
          '• Мем: **4–10** базовых очков. Первое открытие каждого мема за день: **+3**.\n'
          + '• Три категории за 3 минуты: **+12** за комбо. Можно в одной фразе.\n'
          + '• Подхват: другой участник произнёс мем той же категории не больше 20 секунд назад — **+8**, до 3 раз в день.\n'
          + '• Фраза от 6 слов, из них 5 разных, с 1–2 засчитанными мемами: **+3**.\n'
          + '• Три дневных задания: **+15 / +20 / +25**. Смотри /quests.\n'
          + '• Награда не чаще раза в **20 секунд**, один мем — раз в **10 минут**, не больше **3** раз за день '
          + '(база 100% → 40% → 15%). Максимум 3 мема и **60** очков за фразу.\n'
          + `• Потолок: **${settings.dailyCap}** в день. За молчание и время в канале очков нет.\n`
          + '• **−5** за 4 и более повтора одного мема в одной фразе. **−10** за 4 отклонённые попытки фарма за минуту.\n'
          + '• Штрафы применяются к уверенно распознанным фразам, где не меньше 60% слов — мемы. '
          + 'Не чаще раза в минуту, до **40** очков в день; баланс не опускается ниже нуля. Штраф сбрасывает комбо.\n'
          + '• У каждого участника свой постоянный эмодзи в нике и /aura.\n'
          + '• /privacy on — участвовать. /aura — баланс и причины. /top — топ. /leave — выйти.\n\n'
          + 'Это игра по распознанным фразам: бот не оценивает юмор и не умеет надёжно отличать запись от живого голоса.')] });
        break;
      }
      case 'status': {
        let stt = 'недоступен';
        try { const health = await speech.health(); stt = `готов (${health.model})`; } catch { /* reported below */ }
        const session = voice.sessions.get(guildId);
        const deaf = interaction.guild.members.me?.voice;
        await interaction.editReply({ embeds: [embed('Пульс ауры').setDescription(
          `Голос: ${session ? `<#${session.channelId}> · ${session.connection.state.status}` : 'не подключён'}\n`
          + `Наушники бота: ${deaf?.serverDeaf || deaf?.selfDeaf ? '⚠️ заглушены, голос не слышен' : 'включены'}\n`
          + `Распознавание: **${stt}**\nОчередь: ${voice.queue.size}/${voice.queue.max}\n`
          + (nicknames ? `Ники: обновлено ${nicknames.stats.updated}, в очереди ${nicknames.size}.\n`
            + (nicknames.stats.lastIssue ? `Последняя проблема с никами: ${nicknames.stats.lastIssue}\n` : '') : '')
          + `Последняя речь участника: ${relative(session?.lastSpeechAt)}\n`
          + `Последнее начисление: ${relative(session?.lastAwardAt)}\n`
          + `С запуска: принято ${voice.metrics.captured}, распознано ${voice.metrics.transcribed}, `
          + `начислений ${voice.metrics.awarded}, штрафов ${voice.metrics.penalized}, `
          + `пропущено ${voice.metrics.dropped}, ошибок ${voice.metrics.failed}.`)] });
        break;
      }
      default: throw new Error('Неизвестная команда. Обнови команды через npm run register.');
    }
  } catch (error) {
    // Do not log interaction payloads, tokens, voice or transcripts.
    console.warn(`Команда /${interaction.commandName} завершилась ошибкой (${error.name}).`);
    const known = error.message && !/token|https?:|authorization/i.test(error.message);
    const content = known ? error.message.slice(0, 500) : 'Команда не выполнена. Проверь /status и права бота.';
    try {
      if (interaction.deferred || interaction.replied) await interaction.editReply({ content, embeds: [], allowedMentions: { parse: [] } });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    } catch { /* the interaction may have expired */ }
  }
}
