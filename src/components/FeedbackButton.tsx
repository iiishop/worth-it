import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";
export function FeedbackButton({
  onPress,
  hapticsEnabled,
  children,
}: {
  onPress: () => void;
  hapticsEnabled: boolean;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.button
      type="button"
      className="mt-8 rounded-full bg-emerald-950 px-6 py-3 text-white"
      whileTap={reduce ? undefined : { scale: 0.96 }}
      onClick={() => {
        if (hapticsEnabled)
          void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
        onPress();
      }}
    >
      {children}
    </motion.button>
  );
}
