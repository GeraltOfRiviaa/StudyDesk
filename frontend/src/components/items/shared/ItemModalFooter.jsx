import { cn } from "cn";
import { Children } from "react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";

export function ItemModalFooter({ viewMode = false, submitLabel, submitDisabled, onDelete, deleteDisabled, onCancel, cancelDisabled, actions, className }) {
    const hasEditorActions = !viewMode && (submitLabel || onDelete || onCancel);
    if (!hasEditorActions && !Children.toArray(actions).length) return null;

    return (
        <DialogFooter className={cn("shrink-0 border-t pt-3 sm:justify-between", className)}>
            {!viewMode && submitLabel && (
                <Button type="submit" size="sm" disabled={submitDisabled}>
                    {submitLabel}
                </Button>
            )}
            {actions}
            {!viewMode && onDelete && (
                <Button type="button" size="sm" variant="destructive" onClick={onDelete} disabled={deleteDisabled}>
                    Delete
                </Button>
            )}
            {!viewMode && onCancel && (
                <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={cancelDisabled}>
                    Cancel
                </Button>
            )}
        </DialogFooter>
    );
}
