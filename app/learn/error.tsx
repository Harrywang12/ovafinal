"use client";

import Link from "next/link";

export default function LearningError({ reset }: { reset: () => void }) {
  return <main className="site-width min-h-[60vh] py-32"><h1 className="text-3xl font-bold text-primary">This lesson could not be opened.</h1><p className="my-5 text-muted">Try opening it again, or return to the module list.</p><div className="flex flex-wrap gap-4"><button type="button" onClick={reset} className="sport-button">Try again</button><Link href="/learn" className="btn-secondary inline-flex items-center gap-2 px-4 py-3 text-sm font-bold text-primary">All modules</Link></div></main>;
}
