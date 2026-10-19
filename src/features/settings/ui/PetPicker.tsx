import { PETS, savePet } from "../../terminal/arcade/pets";
import { KaiSprite } from "../../terminal/ui/KaiSprite";
import { usePet } from "../../terminal/ui/usePet";
import { playCue } from "../model/sounds";

/**
 * Settings › Appearance › Pet: one card per pet (`terminal/arcade/pets.ts`),
 * waving, with its name. The picked one runs above the chat box, keeps the
 * break strip company and helps with the code puzzle. Rendered by
 * SettingsView.tsx `AppearancePage`.
 */
export function PetPicker() {
  const picked = usePet();
  return (
    <div role="radiogroup" aria-label="Pet" className="flex flex-wrap justify-end gap-2">
      {PETS.map((pet) => {
        const on = pet.id === picked.id;
        return (
          <button
            key={pet.id}
            type="button"
            role="radio"
            aria-checked={on}
            title={pet.description}
            onClick={() => {
              if (on) return;
              savePet(pet.id);
              playCue("switch");
            }}
            className={`flex w-20 flex-col items-center gap-1 rounded-lg border px-2 pt-2 pb-1.5 text-[12px] transition-colors ${
              on
                ? "border-accent bg-accent/10 text-content"
                : "border-content/15 text-content/70 hover:border-content/30 hover:bg-content/10 hover:text-content"
            }`}
          >
            <KaiSprite pet={pet} animation={on ? "wave" : "idle"} size={44} decorative />
            <span className="truncate">{pet.name}</span>
          </button>
        );
      })}
    </div>
  );
}
