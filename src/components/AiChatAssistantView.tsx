import React, { useEffect, useRef, useState } from 'react';
import { Bot, Send, Trash2 } from 'lucide-react';
import { useTradingWorkspace } from '../context/TradingWorkspaceContext';

const QUICK_PROMPTS = [
  'Aaj kitna profit hua?',
  'Abhi kaunsi position open hai?',
  'BTC trade kyun liya ya reject kiya?',
  'Mera real broker balance aur AI risk factor kya hai?',
];

export function AiChatAssistantView() {
  const {
    chatMessages,
    sendingChat,
    sendChatMessage,
    clearChatHistory,
  } = useTradingWorkspace();

  const [inputText, setInputText] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages, sendingChat]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || sendingChat) return;
    setInputText('');
    await sendChatMessage(trimmed);
  };

  return (
    <div className="flex flex-col h-[68vh] min-h-[420px] vision-glass rounded-2xl overflow-hidden">
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-white/12 bg-white/[0.03] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs">
          <Bot className="w-4 h-4 text-amber-300 shrink-0" />
          <div>
            <p className="font-semibold text-[#F3F4F6]">
              LaxmiAI Real-Data Assistant (Hindi / Hinglish / English)
            </p>
            <p className="text-[#9CA3AF]">
              Backed strictly by your live broker balance, active session, positions, and AI audit logs.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={clearChatHistory}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-[#9CA3AF] hover:text-[#F3F4F6] border border-white/12 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Clear
        </button>
      </div>

      {/* Quick Prompts */}
      <div className="px-5 py-2.5 border-b border-white/12 flex flex-wrap items-center gap-2 bg-black/35">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={sendingChat}
            onClick={() => void sendChatMessage(q)}
            className="px-2.5 py-1 text-xs rounded-md border border-white/12 text-[#D1D5DB] hover:border-amber-400/60 hover:text-[#F3F4F6] transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Message Feed */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {chatMessages.map((msg) => {
          const isUser = msg.role === 'user';
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-xl px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap ${
                  isUser
                    ? 'bg-white/[0.11] text-[#F3F4F6] border border-white/18'
                    : 'bg-white/[0.03] text-[#D1D5DB] border border-white/12'
                }`}
              >
                {msg.content}
              </div>
              <span className="text-[10px] font-mono text-[#9CA3AF] mt-1 tabular-nums">
                {isUser ? 'You' : 'LaxmiAI'} ·{' '}
                {new Date(msg.timestamp).toLocaleTimeString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          );
        })}

        {sendingChat && (
          <div className="flex items-start">
            <div className="rounded-xl px-4 py-3 text-xs vision-glass-sub text-[#9CA3AF]">
              Checking live broker & session telemetry...
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input Composer */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="p-3.5 border-t border-white/12 bg-white/[0.03] flex items-center gap-2.5"
      >
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          maxLength={400}
          placeholder='Ask in Hindi, Hinglish or English (e.g. "Aaj kitna profit hua?" or "BTC trade kyun liya?")'
          className="flex-1 vision-input rounded-lg px-3.5 py-2.5 text-xs text-[#F3F4F6] placeholder-[#6B7280] focus:outline-none focus:border-amber-400/60"
        />
        <button
          type="submit"
          disabled={sendingChat || !inputText.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-lg bg-amber-400 text-[#0B0D10] hover:bg-amber-300 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
          Send
        </button>
      </form>
    </div>
  );
}
