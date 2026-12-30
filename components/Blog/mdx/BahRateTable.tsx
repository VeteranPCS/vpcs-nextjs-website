import TableFrame from '@/components/BlogDetails/StephArticle/TableFrame';
import { readBahSnapshot } from '@/lib/bah/snapshots.server';

type Props = {
  base: string;
  year: string | number;
  title?: string;
  readerLayout?: boolean;
};

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(amount);
}

export default function BahRateTable({ base, year, title, readerLayout = false }: Props) {
  const snapshot = readBahSnapshot(base, year);

  if (!snapshot) {
    return (
      <aside className="my-6 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] p-5">
        <p className="text-lg font-bold text-[#292F6C]">
          BAH rates unavailable
        </p>
        <p className="roboto mt-2 text-sm leading-6 text-[#495057]">
          We do not have a committed BAH snapshot for this base and year yet.
          Verify current rates at{' '}
          <a
            href="https://www.travel.dod.mil/Allowances/Basic-Allowance-for-Housing/BAH-Rate-Lookup/"
            className="font-bold text-[#a91f23] underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            travel.dod.mil
          </a>
          .
        </p>
      </aside>
    );
  }

  const label = title ?? `${snapshot.baseName} BAH Rates (${snapshot.year})`;
  const Rank = readerLayout ? 'th' : 'td';
  const table = (
    <table
      className="w-full border-collapse text-left text-sm"
      aria-label={readerLayout ? label : undefined}
      data-comparison={readerLayout ? 'grid' : undefined}
    >
      <thead className={readerLayout ? 'bg-accent-blue text-white' : 'bg-[#F1F3F5] text-[#292F6C]'}>
        <tr>
          {['Paygrade', 'With Dependents', 'Without Dependents', 'Difference'].map(column => (
            <th key={column} scope={readerLayout ? 'col' : undefined} className="px-4 py-3 font-bold">{column}</th>
          ))}
        </tr>
      </thead>
      <tbody className="text-[#495057]">
        {snapshot.ranks.map((rank) => (
          <tr key={rank.rankId} className="border-t border-[#E5E7EB]">
            <Rank scope={readerLayout ? 'row' : undefined} className="px-4 py-3 font-bold text-[#212529]">{rank.rank}</Rank>
            <td className="px-4 py-3">{formatCurrency(rank.withDependents)}</td>
            <td className="px-4 py-3">{formatCurrency(rank.withoutDependents)}</td>
            <td className="px-4 py-3">{formatCurrency(rank.difference)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <section className={readerLayout ? 'my-8 bg-white' : 'my-8 overflow-hidden rounded-lg border border-[#DDE3EA] bg-white'}>
      <div className="bg-[#292F6C] px-5 py-4 text-white" data-rate-banner={readerLayout ? '' : undefined}>
        <h3 className="text-xl font-bold">{label}</h3>
        <p className="roboto mt-1 text-sm text-white/85">
          ZIP {snapshot.primaryZip} · {snapshot.ranks[0]?.mha}
        </p>
      </div>
      {readerLayout ? <TableFrame label={label}>{table}</TableFrame> : <div className="overflow-x-auto">{table}</div>}
      <p className="roboto px-5 py-4 text-xs leading-5 text-[#6C757D]">
        Source: DTMO BAH rate lookup. Snapshot generated {snapshot.generatedAt.slice(0, 10)}.
        Verify current rates at travel.dod.mil before making housing decisions.
      </p>
    </section>
  );
}
