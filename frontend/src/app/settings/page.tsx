import NotificationControl from "../../components/NotificationControl";

export default function SettingsPage() {
  return <main className="min-h-screen bg-slate-50 px-4 py-10"><section className="mx-auto max-w-2xl rounded-3xl border border-slate-200 bg-white p-7"><h1 className="text-3xl font-black">Settings</h1><div className="mt-6"><h2 className="font-bold">Browser notifications</h2><p className="my-2 text-sm leading-6 text-slate-600">Permission is requested only when you press the button. Notifications are optional, and Privacy Mode suppresses filenames and message content.</p><NotificationControl /></div><div className="mt-6 border-t border-slate-200 pt-5"><h2 className="font-bold">Privacy Mode</h2><p className="mt-2 text-sm leading-6 text-slate-600">Enable Privacy Mode per share on the Quick Share page. It is included in the encrypted-link settings so both peers apply the same session policy.</p></div></section></main>;
}
