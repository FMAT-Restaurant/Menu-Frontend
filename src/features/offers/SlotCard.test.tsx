import { render, screen, within } from "@testing-library/react";
import { SlotCard, type SlotDraft } from "./SlotCard";

test.each([[], ["ACTIVE"], ["INACTIVE"], ["ACTIVE", "INACTIVE"]].map(states => [states]))(
  "FE-08 groups have no administrative badge while options keep their states: %j",
  (statuses) => {
    const states = statuses as ("ACTIVE" | "INACTIVE")[];
    const slot: SlotDraft = { name: "Bebidas", quantity: 2, course: "bebida",
      options: states.map((status, index) => ({ displayName: `Opción ${index}`, sourceType: "RECIPE", status })) };
    render(<SlotCard slot={slot} slotIndex={0} onEdit={jest.fn()} onDelete={jest.fn()}
      onAddOption={jest.fn()} onEditOption={jest.fn()} onDeleteOption={jest.fn()} onToggleOptionStatus={jest.fn()} />);
    const card = screen.getByRole("article", { name: "Grupo Bebidas" });
    expect(within(card).queryByText(/^(Activo|Inactivo)$/)).not.toBeInTheDocument();
    expect(within(card).getByText("2 rondas de selección")).toBeVisible();
    expect(within(card).getByText("Bebida")).toBeVisible();
    states.forEach((status, index) => {
      expect(within(screen.getByTestId(`slot-option-${index}`)).getByText(status === "ACTIVE" ? "Activa" : "Inactiva")).toBeVisible();
    });
  },
);
