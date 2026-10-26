import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'Ambassadors — Demo Workspace', description: 'A self-improving customer relationship and execution platform.' };
export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }
