// Loaded into the playground's process by playground.js. The playground only
// passes on channel messages that @mention the bot. The real app may read all
// of them (ChannelMessage.Read.Group in the manifest), which is how plain
// thread replies reach the visitor.

const Module = require('node:module');

const FROM = '(isPersonalChat||isBotMentioned)&&(afterAll=';
const TO = '(isPersonalChat||isBotMentioned||postConversation||"post"===conversation.type)&&(afterAll=';

const compile = Module.prototype._compile;
Module.prototype._compile = function (source, file, ...rest) {
  if (/m365agentsplayground[\\/]dist[\\/]index\.js$/.test(file)) {
    if (!source.includes(FROM)) console.warn('playground: changed in this version; thread replies must @mention the bot');
    source = source.replace(FROM, () => TO);
  }
  return compile.call(this, source, file, ...rest);
};
