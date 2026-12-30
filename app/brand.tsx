import Image from 'next/image';
/** The product's own circle and glyph, the same file as the browser icon. */
export function BrandMark({size=28}:{size?:number}) { return <Image unoptimized src="/brand.svg" width={size} height={size} alt=""/>; }
