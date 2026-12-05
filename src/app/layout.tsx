import type { Metadata } from "next";
import { JetBrains_Mono, Sora } from "next/font/google";
import { ConvexClientProvider } from "@/components/providers/ConvexClientProvider";
import "./globals.css";

const brandSans = Sora({
  variable: "--font-brand-sans",
  subsets: ["latin"],
});

const brandMono = JetBrains_Mono({
  variable: "--font-brand-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "RabbitHoleAI",
  description: "A visual workspace for branching AI thinking.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: "try{var d=document.documentElement,v=JSON.parse(localStorage.getItem('canvas-theme-vars')||'{}');for(var k in v)d.style.setProperty(k,v[k]);if(localStorage.getItem('canvas-theme')==='dark')d.classList.add('dark')}catch(e){}" }} />
      </head>
      <body
        className={`${brandSans.variable} ${brandMono.variable} antialiased`}
      >
        <ConvexClientProvider>
          {children}
        </ConvexClientProvider>
      </body>
    </html>
  );
}
