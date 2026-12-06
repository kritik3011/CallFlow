import { Clock } from 'lucide-react';

export function MilestonePlaceholderPage({
  title,
  milestone,
  description,
}: {
  title: string;
  milestone: string;
  description: string;
}) {
  return (
    <div className="max-w-2xl mx-auto mt-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center space-y-3">
      <div className="w-12 h-12 mx-auto rounded-2xl bg-brand-50 dark:bg-brand-500/15 text-brand-600 dark:text-indigo-300 flex items-center justify-center">
        <Clock className="w-6 h-6" />
      </div>
      <div className="inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
        Scheduled for {milestone}
      </div>
      <h2 className="text-xl font-bold">{title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{description}</p>
    </div>
  );
}
