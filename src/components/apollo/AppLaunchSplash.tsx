"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { TandemLogo } from "@/components/ui/TandemLogo";
import { triggerHaptic } from "@/lib/haptics";

const SPLASH_DURATION_MS = 850;

/**
 * Minimalist cold-launch splash screen rendered once per app open across both
 * authenticated sessions and the login route. Dismisses automatically or on tap.
 */
export function AppLaunchSplash() {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (prefersReducedMotion || params.get("nosplash") === "1") {
        setVisible(false);
        return;
      }
    } catch {
      // Ignore query access error
    }

    const timer = window.setTimeout(() => {
      setVisible(false);
    }, SPLASH_DURATION_MS);

    return () => window.clearTimeout(timer);
  }, [prefersReducedMotion]);

  const isSplashVisible = visible && !prefersReducedMotion;

  useEffect(() => {
    if (!isSplashVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        triggerHaptic("light");
        setVisible(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isSplashVisible]);

  const dismissSplash = () => {
    triggerHaptic("light");
    setVisible(false);
  };

  return (
    <AnimatePresence>
      {isSplashVisible && (
        <motion.div
          key="tandem-root-splash"
          role="button"
          tabIndex={0}
          aria-label="Pular tela de abertura"
          onClick={dismissSplash}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || e.key === "Escape") {
              e.preventDefault();
              dismissSplash();
            }
          }}
          initial={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 1.03 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-[90] flex cursor-pointer flex-col items-center justify-center bg-[var(--bg-canvas)] px-6 select-none"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ backgroundImage: "var(--halo-ambient)" }}
          />

          <div className="relative z-10 flex flex-col items-center text-center">
            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.46, ease: [0.22, 1, 0.36, 1] }}
            >
              <ApolloMascot state="laugh_wave" size={148} priority />
            </motion.div>

            <motion.div
              initial={{
                opacity: 0,
                y: 10,
                scale: 0.96,
              }}
              animate={{
                opacity: 1,
                y: 0,
                scale: 1,
              }}
              transition={{
                delay: 0.16,
                type: "spring",
                stiffness: 260,
                damping: 24,
              }}
              className="mt-5 flex items-center justify-center"
            >
              <TandemLogo height={48} animated />
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

