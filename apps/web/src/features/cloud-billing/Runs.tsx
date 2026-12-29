/** Runs are an estimate: the sign is read out as "About". */
export function ApproximateSign() {
  return (
    <>
      <span aria-hidden='true'>≈</span>
      <span className='sr-only'>About</span>
    </>
  );
}

export function Runs({ count }: { count: number }) {
  return (
    <>
      <ApproximateSign /> {count.toLocaleString()} {count === 1 ? 'run' : 'runs'}
    </>
  );
}
