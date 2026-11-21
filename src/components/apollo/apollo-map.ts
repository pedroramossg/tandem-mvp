export type ApolloState =
  | "waving"
  | "laugh_wave"
  | "idle"
  | "blink"
  | "fire"
  | "flex"
  | "strong"
  | "sad"
  | "cry"
  | "frozen";

export interface ApolloAssetEntry {
  webp: string;
  staticWebp: string;
  avif: string;
  animated: boolean;
  width: number;
  height: number;
  alt: string;
}

export const APOLLO_ASSETS: Record<ApolloState, ApolloAssetEntry> = {
  waving: {
    webp: "/apollo/waving.webp",
    staticWebp: "/apollo/waving.webp",
    avif: "/apollo/waving.avif",
    animated: false,
    width: 384,
    height: 384,
    alt: "Apollo acenando para dar boas-vindas",
  },
  laugh_wave: {
    webp: "/apollo/laugh_wave.webp",
    staticWebp: "/apollo/laugh_wave.static.webp",
    avif: "/apollo/laugh_wave.avif",
    animated: true,
    width: 384,
    height: 384,
    alt: "Apollo rindo e acenando animado",
  },
  idle: {
    webp: "/apollo/idle.webp",
    staticWebp: "/apollo/idle.webp",
    avif: "/apollo/idle.avif",
    animated: false,
    width: 384,
    height: 384,
    alt: "Apollo descansando atento",
  },
  blink: {
    webp: "/apollo/blink.webp",
    staticWebp: "/apollo/blink.static.webp",
    avif: "/apollo/blink.avif",
    animated: true,
    width: 384,
    height: 384,
    alt: "Apollo piscando calmamente",
  },
  fire: {
    webp: "/apollo/fire.webp",
    staticWebp: "/apollo/fire.static.webp",
    avif: "/apollo/fire.avif",
    animated: true,
    width: 384,
    height: 384,
    alt: "Apollo segurando a chama do streak do casal",
  },
  flex: {
    webp: "/apollo/flex.webp",
    staticWebp: "/apollo/flex.static.webp",
    avif: "/apollo/flex.avif",
    animated: true,
    width: 384,
    height: 384,
    alt: "Apollo flexionando os músculos depois do treino",
  },
  strong: {
    webp: "/apollo/strong.webp",
    staticWebp: "/apollo/strong.webp",
    avif: "/apollo/strong.avif",
    animated: false,
    width: 384,
    height: 384,
    alt: "Apollo forte comemorando um recorde pessoal",
  },
  sad: {
    webp: "/apollo/sad.webp",
    staticWebp: "/apollo/sad.webp",
    avif: "/apollo/sad.avif",
    animated: false,
    width: 384,
    height: 384,
    alt: "Apollo cabisbaixo lembrando de registrar o dia",
  },
  cry: {
    webp: "/apollo/cry.webp",
    staticWebp: "/apollo/cry.static.webp",
    avif: "/apollo/cry.avif",
    animated: true,
    width: 384,
    height: 384,
    alt: "Apollo chorando com risco de perder o streak",
  },
  frozen: {
    webp: "/apollo/frozen.webp",
    staticWebp: "/apollo/frozen.static.webp",
    avif: "/apollo/frozen.avif",
    animated: true,
    width: 384,
    height: 384,
    alt: "Apollo congelado com o streak pausado no gelo",
  },
};
