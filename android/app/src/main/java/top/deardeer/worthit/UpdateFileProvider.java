package top.deardeer.worthit;

import androidx.core.content.FileProvider;

// A distinct component keeps installer grants separate from the sharing provider.
public final class UpdateFileProvider extends FileProvider {}
